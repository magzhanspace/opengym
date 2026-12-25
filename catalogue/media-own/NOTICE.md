# This fork's own exercise media

The stills (`still/`) and animations (`clip/`) here belong to exercises this fork added itself
(ids 12019 and up, see FORK.md). They are **not** Gym visual's.

- 12019 to 12021 were made for this fork with OpenAI image generation from text prompts only. Nothing
  from `catalogue/media/` was shown to the model.
- 12022 to 12058 are pictures of 3D clips from
  [TalktoFit 3D Exercises](https://github.com/cihataykas/talktofit-3d-exercises) (commit `f28f0b3bc4`),
  drawn with its own web player on the male body. MIT License, also for the gym machines in them, which
  come from [gym3d](https://github.com/devteamdrew/gym3d). Both licence texts are in the
  repository's [NOTICE.md](../../NOTICE.md).

Same format as the licensed set: `<id>.webp` and `<id>.mp4`, 180×180 px, the MP4 at 10 fps.
`scripts/catalogue/check-media.mjs` checks the size, and that no file here shadows one in
`catalogue/media/`. The web image and `stage-media.mjs` copy both folders into `exercise-media/`.
