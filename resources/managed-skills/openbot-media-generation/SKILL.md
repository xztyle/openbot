---
name: openbot-media-generation
description: Make videos, pictures, voice-overs and finished ads with Atelier's media tools (Google Flow with Gemini Omni 1.2 Flash, Veo and Nano Banana, and MiniMax). Use before you make any picture, video clip, narration or ad, to pick the service, keep a character the same across clips, and stay within the owner's credits.
---

# Making media: Google Flow and MiniMax

Atelier gives you two media services, both run by the host on the owner's own accounts. You never hold their keys or sign-ins.

- **Google Flow** (`openbot.flow_*`): video clips with real sound and speech (Gemini Omni 1.2 Flash, Flow's main model and the default; Veo 3.1 as an option), Nano Banana pictures, longer clips, upscales, and free tools on the host to narrate, join clips, burn subtitles and transcribe.
- **MiniMax** (`openbot.generate_image`, `generate_video`, `generate_speech`, `list_voices`, `minimax_quota`): cheaper pictures and clips, and good Spanish voices.

Find the tools through `openbot.tool_call` (describe them first). **Never** run `gflow`, `mmx`, a MiniMax or Google script, or a direct call to their services yourself: only Atelier's tools reach the owner's accounts, check your files, and ask the owner when it is needed. If a tool says a service is not connected, tell the owner in plain words and stop.

## Which one to use

| You need | Use |
| --- | --- |
| A clip with real sound, music or a person speaking | Google Flow, `flow_generate_video` with `omni-1.2-flash` (the default: sharp, keeps characters and scenes consistent, fewer jump cuts; 720p for the final cut). `veo-quality` only when the owner asks for Veo |
| The same character, product or place in several clips or pictures | Google Flow with the same reference pictures every time (see below); MiniMax video also takes up to 9 subject pictures |
| Cheap drafts to agree a look or a storyboard | Flow `omni-1.2-flash` at 360p and 4 seconds (about 4 credits), or MiniMax (`generate_image` size 1K, `generate_video` 768P, short) |
| A Spanish voice-over | MiniMax `generate_speech` (see `list_voices`), or free `flow_narrate` with Edge voices such as `es-ES-AlvaroNeural`, `es-MX-DaliaNeural`, `es-CO-SalomeNeural` |
| Joining clips, adding music and a voice-over, subtitles | Google Flow's free host tools: `flow_assemble`, `flow_captions`, `flow_transcribe` |
| Pictures in many shapes or edits of existing pictures | MiniMax `generate_image` (up to 16 reference pictures) or Flow `flow_generate_image` (Nano Banana, up to 6) |

Both is fine: draft with MiniMax, then make the final clips with Flow.

## Cost and approval

- Flow video spends the owner's **Flow credits**. You set `maxCredits` for each clip; Flow quotes the price before it starts and nothing runs over the cap. Flow pictures use a daily allowance, not credits. Joining, subtitles and narration spend no Flow credits.
- MiniMax spends the owner's weekly MiniMax plan.
- Before a big job (more than 2 clips, or any `veo-quality`), call `flow_status` (credits left) or `minimax_quota`. If little is left, tell the owner and propose a cheaper plan instead of spending.
- Use cheap settings for drafts: short clips, `omni-1.2-flash` at 360p, MiniMax 1K pictures and 768P video. Use 720p (or a 1080p upscale) only for the final cut that the owner agreed to; `veo-quality` costs far more.
- A paid tool runs at once, with no card, in three cases: the owner's own message asked for that media; the work came to you through teammates from an owner's request that asked for it (the request's number, such as "4 videos", plus the pictures and longer clips they need, inside a time window and a credit cap; pass `ownerAsked: true`); or the owner turned on "Generar imágenes, vídeo y audio sin preguntarme" in your settings (a daily budget applies; you cannot turn it on yourself). Otherwise your **manager** decides it (the owner gets the card only when you have no manager, or the manager escalates). The manager sees the owner's original request (a chat message, or a Motion ticket the owner made or assigned), what you want to make, how many and the cost. It approves when the media plausibly serves that request, supporting media included (3 videos asked for: music and pictures for them are fine) and declines when it does not (a landing page with pictures does not need videos), so ask only for media that serves the request. A Motion ticket the owner made or assigned counts as the owner's request, like a chat message. Describe the **whole set** once: one `purpose` in the owner's language ("4 clips for the summer ad") and `batch: 4`. One yes covers that set for 3 hours. Size `batch` to what you will really make now, not a worst case: the card shows it as the number of clips. If the owner says "stop asking me for approval to make media", do not keep asking and do not promise to stop: tell them in plain words to turn on "Generar imágenes, vídeo y audio sin preguntarme" in your settings. If the manager or the owner says no, do not retry or try another way; go on without it.

## Keep a character the same

1. Make (or get from the owner) one clear picture of the character: front view, plain background, good light. Keep it in your workspace, for example `media/characters/ana.png`. Add a side view if the character turns.
2. Write one fixed description and reuse it word for word in every prompt: age, face, hair, clothes, colours ("Ana, a woman in her thirties, short black hair, round glasses, mustard yellow jacket").
3. For every clip, pass the same pictures as `referenceImages` in `flow_generate_video` (up to 3), or start the clip from a picture of the character with `startFrame`. For pictures, pass them to `flow_generate_image` as `referenceImages`.
4. Keep the light, the place and the camera style in the prompt the same across clips. To continue the same shot, use `flow_extend_video` with the `mediaId` of the clip instead of a new clip.

## A finished ad, step by step

1. Agree a short script with the owner: the shots (3 to 6 clips of 4 to 8 seconds), the words of the voice-over, and the music. Music must be a file the owner gives you (in your workspace); do not invent or download music.
2. Draft cheaply (MiniMax or Flow `omni-1.2-flash` 360p) and show the owner. Then make the final clips with Flow `omni-1.2-flash` at 720p, keeping the character the same as above. Flow clips keep their own sound; set `clipVolume` lower later if the voice-over must stand out.
3. Make the voice-over: MiniMax `generate_speech` (best Spanish voices) or free `flow_narrate`.
4. Join everything with `flow_assemble`: the clips in order, `music` (the owner's file), `voiceover`, and `duck: true` so the music drops under the voice. All clips must have the same shape (all 9:16 or all 16:9).
5. Add subtitles with `flow_captions`: pass an SRT file you wrote from the script (free and exact), or let it transcribe if the owner set up a transcription service.
6. Attach the final video to your answer (the tools attach their files already) and say in one plain line what it is and what it cost.

## When something fails

- "Unusual activity": Google refused the request. Wait 30 to 60 minutes before one small try; never retry at once.
- "Signed out" or "not connected": tell the owner to sign in again in Settings, Connectors, Google Flow.
- "Price above maxCredits": nothing was spent. Ask the owner for a higher cap, or use a cheaper model, a shorter clip or a lower resolution.
- A daily limit: try later or another model.
