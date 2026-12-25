# This fork's own exercise media

The stills (`still/`) and animations (`clip/`) here are **not** Gym visual's. They belong to
exercises this fork added itself (ids 12019 and up, see FORK.md), and to openGym exercises whose
licensed drawing the fork replaced with a 3D clip.

- 12019 to 12021 were made for this fork with OpenAI image generation from text prompts only. Nothing
  from `catalogue/media/` was shown to the model.
- Everything else is a picture of a 3D clip from
  [TalktoFit 3D Exercises](https://github.com/cihataykas/talktofit-3d-exercises) (commit `f28f0b3bc4`),
  drawn with its own web player. MIT License, also for the gym machines in them, which come from
  [gym3d](https://github.com/devteamdrew/gym3d). Both licence texts are in the repository's
  [NOTICE.md](../../NOTICE.md). 12022 to 12058 are new exercises, on the male body.
  `scripts/catalogue/ttf-clips.json` lists the replaced drawings and the clip each one shows. An
  exercise's female figure (`femaleVariant`) shows the clip's female body. The pairs were matched by
  exercise names and instructions, not by looking at the licensed pictures.

Same format as the licensed set: `<id>.webp` and `<id>.mp4`, 180×180 px, the MP4 at 10 fps.
`scripts/catalogue/check-media.mjs` checks the size, and that no file here shadows one in
`catalogue/media/`: a replaced drawing's licensed files are deleted there. The web image and
`stage-media.mjs` copy both folders into `exercise-media/`. After changing a file that is already
live, raise `MEDIA_REV` in `frontend/src/lib/exercises.js`, or browsers keep showing the old one.
