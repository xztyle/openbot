# Starts an agent's provider process in a Landlock jail on a Linux server (see
# src/backend/agent-jail.ts and docs/self-hosted-server.md#agent-jail). Main runs it as
#
#   python3 -I -S agent-jail.py [--read PATH]... [--write PATH]... [--device PATH]... -- COMMAND [ARG]...
#
# It restricts itself and then replaces itself with COMMAND, so the provider process and every
# program it starts (the shell, the MCP servers, the build tools) keep the jail. Nothing inside can
# take it away. A path that is not given is out of reach: a file cannot be read, written, listed or
# run there. `--read` paths can be read and run, `--write` paths can also be changed, and `--device`
# paths can be read, written and given terminal commands, but nothing can be made in them. Landlock
# also keeps the process from reading the memory, the environment or the open files of a process
# outside its jail (another agent's, main's or PID 1's in /proc) and from sending it a signal.
#
# Landlock needs no privilege, no namespace and no change to the container: Docker's own AppArmor
# profile refuses the mounts that bubblewrap needs. `--probe` prints the Landlock version of the
# kernel, or 0. A problem stops the start with exit code 125, so the provider never runs unjailed
# from here. Standard library only.
#
# `--view PATH` can be read but not run. `--untrusted PORT` is the jail of an untrusted agent
# (src/backend/untrusted): the process may open a TCP connection only to PORT, the host's egress
# proxy on 127.0.0.1, and bind none (Landlock 4); it cannot reach abstract UNIX sockets (Landlock 6);
# a seccomp filter refuses UDP, raw and packet sockets and io_uring, which Landlock does not cover;
# and the environment keeps no GitHub or file-key variable and sends every request through the proxy.
#
# The network of an untrusted agent is also its own: the process runs in a private network
# namespace (user and network, made without privilege) that has only a loopback interface. It has no
# route to the internet or to any service on the host's loopback. The one way out is the egress proxy,
# bridged in: a relay inside listens on 127.0.0.1:PORT and hands each connection, as a file
# descriptor, to a relay left outside, which connects to the real proxy on the host's 127.0.0.1:PORT.
# Where the namespace cannot be made the jail stays Landlock alone (connect to PORT only), unless
# `--open-loopback` asks for it: a provider whose helper listens on an ephemeral loopback port (Gemini)
# then needs the namespace, because the jail lets it bind and connect on any port of that private
# loopback, which reaches nothing but itself and the proxy; without the namespace it does not start.
import ctypes
import fcntl
import os
import select
import signal
import socket
import stat
import struct
import sys
import threading

CREATE_RULESET = 444
ADD_RULE = 445
RESTRICT_SELF = 446
RULE_PATH_BENEATH = 1
CREATE_RULESET_VERSION = 1
PR_SET_NO_NEW_PRIVS = 38
PR_SET_SECCOMP = 22
SECCOMP_MODE_FILTER = 2
RULE_NET_PORT = 2
NET_BIND_TCP = 1 << 0
NET_CONNECT_TCP = 1 << 1
SCOPE_ABSTRACT_UNIX_SOCKET = 1 << 0

EXECUTE = 1 << 0
WRITE_FILE = 1 << 1
READ_FILE = 1 << 2
READ_DIR = 1 << 3
REFER = 1 << 13
TRUNCATE = 1 << 14
IOCTL_DEV = 1 << 15
SCOPE_SIGNAL = 1 << 1

# The file rights of each version: 1 has bits 0 to 12, 2 adds REFER, 3 TRUNCATE, 5 IOCTL_DEV.
FILE_ONLY = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE | IOCTL_DEV
FAILED = 125

libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long


def fail(message):
    sys.stderr.write("openbot agent jail: %s\n" % message)
    sys.stderr.flush()
    os._exit(FAILED)


def abi():
    version = libc.syscall(CREATE_RULESET, None, ctypes.c_size_t(0), ctypes.c_uint32(CREATE_RULESET_VERSION))
    return version if version > 0 else 0


def handled_rights(version):
    rights = (1 << 13) - 1
    if version >= 2:
        rights |= REFER
    if version >= 3:
        rights |= TRUNCATE
    if version >= 5:
        rights |= IOCTL_DEV
    return rights


def parse(argv):
    rules = []
    jail_env = None
    untrusted = None
    index = 0
    open_loopback = False
    while index < len(argv):
        flag = argv[index]
        if flag == "--":
            return rules, jail_env, untrusted, open_loopback, argv[index + 1 :]
        if flag == "--open-loopback":
            open_loopback = True
            index += 1
            continue
        if flag == "--untrusted":
            if index + 1 >= len(argv) or not argv[index + 1].isdigit() or not 0 < int(argv[index + 1]) < 65536:
                fail("--untrusted takes the port of the egress proxy")
            untrusted = int(argv[index + 1])
            index += 2
            continue
        if flag == "--jail-env":
            if index + 4 >= len(argv):
                fail("--jail-env takes the real home, the agent's home, its temporary and its runtime folders")
            jail_env = argv[index + 1 : index + 5]
            index += 5
            continue
        if flag not in ("--read", "--view", "--write", "--device") or index + 1 >= len(argv):
            fail("unknown argument %r" % flag)
        rules.append((flag[2:], argv[index + 1]))
        index += 2
    fail("no command after --")


# What `jailEnvironment` in agent-jail.ts does, for a process whose environment main does not make.
DROPPED = ("DBUS_SESSION_BUS_ADDRESS", "GNOME_KEYRING_CONTROL", "SSH_AUTH_SOCK", "OPENBOT_AUTOMATION_DIR")
MOVED = ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME")


def jailed_environment(environment, real_home, home, temporary, runtime):
    result = {name: value for name, value in environment.items() if name not in DROPPED}
    for name in MOVED:
        value = result.get(name)
        if not value or not os.path.isabs(value):
            continue
        inside = os.path.relpath(value, real_home)
        if inside == ".":
            result[name] = home
        elif not inside.startswith(".."):
            result[name] = os.path.join(home, inside)
    result.update(
        HOME=home,
        TMPDIR=temporary,
        TMP=temporary,
        TEMP=temporary,
        XDG_RUNTIME_DIR=runtime,
        OPENBOT_AGENT_JAILED="1",
    )
    return result


def rights_of(kind, handled):
    read = EXECUTE | READ_FILE | READ_DIR
    if kind == "read":
        return read
    if kind == "view":
        return READ_FILE | READ_DIR
    if kind == "device":
        return (read | WRITE_FILE | TRUNCATE | IOCTL_DEV) & handled
    return handled


# The variables an untrusted agent's process never gets: the GitHub connection and file keys.
UNTRUSTED_DROPPED_PREFIXES = ("GH_", "GITHUB_", "GIT_")
PROXY_NAMES = ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy")


def untrusted_environment(environment, port):
    result = {
        name: value
        for name, value in environment.items()
        if not name.startswith(UNTRUSTED_DROPPED_PREFIXES) and not name.endswith("_FILE")
    }
    for name in ("NO_PROXY", "no_proxy"):
        result.pop(name, None)
    proxy = "http://127.0.0.1:%d" % port
    for name in PROXY_NAMES:
        result[name] = proxy
    result.update(
        DISABLE_TELEMETRY="1",
        DISABLE_ERROR_REPORTING="1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
        OPENBOT_AGENT_UNTRUSTED="1",
    )
    return result


# seccomp: the BPF program that refuses non-stream internet sockets, packet sockets and io_uring.
AUDIT_ARCH = {"x86_64": 0xC000003E, "aarch64": 0xC00000B7}
SOCKET_NR = {"x86_64": 41, "aarch64": 198}
IO_URING_SETUP_NR = 425
X32_BIT = 0x40000000
AF_INET, AF_INET6, AF_PACKET = 2, 10, 17
SOCK_STREAM = 1
RET_ALLOW = 0x7FFF0000
RET_EPERM = 0x00050000 | 1


def install_seccomp():
    machine = os.uname().machine
    arch = AUDIT_ARCH.get(machine)
    if arch is None:
        fail("no seccomp filter for this machine (%s)" % machine)
    socket_nr = SOCKET_NR[machine]
    LD, JEQ, JGE, RET, AND = 0x20, 0x15, 0x35, 0x06, 0x54
    labels = {}
    code = []

    def emit(op, k, jt=None, jf=None):
        code.append([op, jt, jf, k])

    # Each jump names a label; they are resolved below.
    emit(LD, 4)
    emit(JEQ, arch, "abi", "refuse")
    labels["abi"] = len(code)
    emit(LD, 0)
    emit(JGE, X32_BIT, "refuse", "native")
    labels["native"] = len(code)
    emit(JEQ, IO_URING_SETUP_NR, "refuse", "not_uring")
    labels["not_uring"] = len(code)
    emit(JEQ, socket_nr, "socket", "allow")
    labels["socket"] = len(code)
    emit(LD, 16)
    emit(JEQ, AF_PACKET, "refuse", "not_packet")
    labels["not_packet"] = len(code)
    emit(JEQ, AF_INET, "inet", "not_inet")
    labels["not_inet"] = len(code)
    emit(JEQ, AF_INET6, "inet", "allow")
    labels["inet"] = len(code)
    emit(LD, 24)
    emit(AND, 0xF)
    emit(JEQ, SOCK_STREAM, "allow", "refuse")
    labels["refuse"] = len(code)
    emit(RET, RET_EPERM)
    labels["allow"] = len(code)
    emit(RET, RET_ALLOW)
    packed = b""
    for index, (op, jt, jf, k) in enumerate(code):
        relative = []
        for target in (jt, jf):
            if target is None:
                relative.append(0)
                continue
            offset = labels[target] - index - 1
            if not 0 <= offset < 256:
                fail("seccomp jump out of range")
            relative.append(offset)
        packed += struct.pack("=HBBI", op, relative[0], relative[1], k)
    filter_buffer = ctypes.create_string_buffer(packed, len(packed))
    program = struct.pack("=HxxxxxxQ", len(code), ctypes.addressof(filter_buffer))
    program_buffer = ctypes.create_string_buffer(program, len(program))
    if libc.prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, program_buffer, 0, 0) != 0:
        fail("cannot install the seccomp filter (errno %d)" % ctypes.get_errno())


# The private network: see the header.
CLONE_NEWUSER = 0x10000000
CLONE_NEWNET = 0x40000000
PR_SET_PDEATHSIG = 1
SIOCGIFFLAGS = 0x8913
SIOCSIFFLAGS = 0x8914
IFF_UP = 1


def exit_after(process):
    # A pidfd becomes readable when its process ends.
    select.select([process], [], [])
    os._exit(0)


def die_with_parent(parent):
    # The kernel sends the death signal in the name of the parent, which is in the jail by then, and
    # Landlock keeps its signals inside. So a thread also waits for the parent to end.
    libc.prctl(PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0)
    process = os.pidfd_open(parent)
    if os.getppid() != parent:
        os._exit(1)
    threading.Thread(target=exit_after, args=(process,), daemon=True).start()


def pump(source, target):
    try:
        while True:
            data = source.recv(65536)
            if not data:
                break
            target.sendall(data)
    except OSError:
        pass
    for end, how in ((target, socket.SHUT_WR), (source, socket.SHUT_RD)):
        try:
            end.shutdown(how)
        except OSError:
            pass


def relay(inner, outer):
    # Both ends close once both directions are done.
    thread = threading.Thread(target=pump, args=(inner, outer), daemon=True)
    thread.start()
    pump(outer, inner)
    thread.join()
    inner.close()
    outer.close()


def serve_outside(control, port, parent):
    # In the host's network: connect each handed-over descriptor to the real egress proxy.
    die_with_parent(parent)
    while True:
        try:
            message, fds, _flags, _address = socket.recv_fds(control, 1, 4)
        except OSError:
            break
        if not message and not fds:
            break
        for fd in fds:
            inner = socket.socket(fileno=fd)
            try:
                outer = socket.create_connection(("127.0.0.1", port), timeout=10)
                outer.settimeout(None)
            except OSError:
                inner.close()
                continue
            threading.Thread(target=relay, args=(inner, outer), daemon=True).start()
    os._exit(0)


def serve_inside(listener, control, parent):
    # In the private network: every connection to 127.0.0.1:PORT goes to the relay outside.
    die_with_parent(parent)
    while True:
        try:
            client, _address = listener.accept()
        except OSError:
            break
        near, far = socket.socketpair()
        try:
            socket.send_fds(control, [b"x"], [far.fileno()])
        except OSError:
            client.close()
            near.close()
            far.close()
            break
        far.close()
        threading.Thread(target=relay, args=(client, near), daemon=True).start()
    os._exit(0)


def loopback_up():
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        request = bytearray(struct.pack("=16sH", b"lo", 0).ljust(40, b"\0"))
        fcntl.ioctl(probe, SIOCGIFFLAGS, request)
        flags = struct.unpack_from("=H", request, 16)[0] | IFF_UP
        struct.pack_into("=H", request, 16, flags)
        fcntl.ioctl(probe, SIOCSIFFLAGS, request)
    finally:
        probe.close()


def private_network(port):
    """Moves this process into its own user and network namespace, bridges the proxy port in, and
    returns True. Returns False, with this process unchanged, when the kernel refuses."""
    uid, gid = os.getuid(), os.getgid()
    parent = os.getpid()
    outside, inside = socket.socketpair()
    relay_pid = os.fork()
    if relay_pid == 0:
        inside.close()
        serve_outside(outside, port, parent)
    outside.close()
    if libc.unshare(CLONE_NEWUSER | CLONE_NEWNET) != 0:
        os.kill(relay_pid, signal.SIGKILL)
        os.waitpid(relay_pid, 0)
        inside.close()
        return False
    try:
        for name, text in (("setgroups", "deny"), ("uid_map", "%d %d 1" % (uid, uid)), ("gid_map", "%d %d 1" % (gid, gid))):
            with open("/proc/self/" + name, "w") as handle:
                handle.write(text)
        loopback_up()
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(("127.0.0.1", port))
        listener.listen(64)
    except OSError as error:
        # Already in a new namespace: it cannot be left, so this start stops.
        fail("cannot set up the private network (%s)" % error.strerror)
    if os.fork() == 0:
        serve_inside(listener, inside, parent)
    listener.close()
    inside.close()
    return True


def main():
    if sys.argv[1:] == ["--probe"]:
        print(abi())
        return
    rules, jail_env, untrusted, open_loopback, command = parse(sys.argv[1:])
    if not command:
        fail("no command after --")
    version = abi()
    # Version 3 is the first that controls truncation, without which a file outside the jail could
    # still be emptied.
    if version < 3:
        fail("this kernel has no Landlock, or a version older than 3 (%d)" % version)
    handled = handled_rights(version)
    # Version 6 keeps signals inside the jail. Abstract UNIX sockets stay open: X11 clients reach
    # the agent display through one first and do not fall back to the socket file when refused.
    scoped = SCOPE_SIGNAL if version >= 6 else 0
    handled_net = 0
    if untrusted is not None:
        # An untrusted agent has no display, and its network is the proxy alone.
        if version < 6:
            fail("an untrusted agent needs Landlock 6 or newer (%d)" % version)
        isolated = private_network(untrusted)
        if open_loopback and not isolated:
            fail("this provider needs a private network namespace, which this server refuses")
        # In the namespace there is no network but its own loopback and the proxy, so a provider
        # that asked for it may use any port there; otherwise Landlock still allows the proxy port alone.
        if not (open_loopback and isolated):
            handled_net = NET_BIND_TCP | NET_CONNECT_TCP
        scoped |= SCOPE_ABSTRACT_UNIX_SOCKET
    size = 24 if version >= 6 else 16 if version >= 4 else 8
    attr = ctypes.create_string_buffer(struct.pack("=QQQ", handled, handled_net, scoped)[:size], size)
    ruleset = libc.syscall(CREATE_RULESET, attr, ctypes.c_size_t(size), ctypes.c_uint32(0))
    if ruleset < 0:
        fail("cannot make a Landlock ruleset (errno %d)" % ctypes.get_errno())
    for kind, path in rules:
        try:
            fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
        except OSError:
            # A folder that went away since main planned the jail stays out of reach.
            continue
        allowed = rights_of(kind, handled)
        if not stat.S_ISDIR(os.fstat(fd).st_mode):
            allowed &= FILE_ONLY
        rule = ctypes.create_string_buffer(struct.pack("=Qi", allowed, fd), 12)
        result = libc.syscall(ADD_RULE, ctypes.c_int(ruleset), ctypes.c_int(RULE_PATH_BENEATH), rule, ctypes.c_uint32(0))
        error = ctypes.get_errno()
        os.close(fd)
        if result < 0:
            fail("cannot add %s (errno %d)" % (path, error))
    if handled_net:
        rule = ctypes.create_string_buffer(struct.pack("=QQ", NET_CONNECT_TCP, untrusted), 16)
        if libc.syscall(ADD_RULE, ctypes.c_int(ruleset), ctypes.c_int(RULE_NET_PORT), rule, ctypes.c_uint32(0)) < 0:
            fail("cannot allow the egress proxy port (errno %d)" % ctypes.get_errno())
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        fail("cannot set no_new_privs (errno %d)" % ctypes.get_errno())
    if libc.syscall(RESTRICT_SELF, ctypes.c_int(ruleset), ctypes.c_uint32(0)) < 0:
        fail("cannot enter the jail (errno %d)" % ctypes.get_errno())
    os.close(ruleset)
    if untrusted is not None:
        install_seccomp()
    environment = dict(os.environ)
    if jail_env:
        environment = jailed_environment(environment, *jail_env)
    if untrusted is not None:
        environment = untrusted_environment(environment, untrusted)
    try:
        # A name without a slash is found on the PATH of the process, as a spawn finds it.
        os.execvpe(command[0], command, environment)
    except OSError as error:
        fail("cannot start %s: %s" % (command[0], error.strerror))


main()
