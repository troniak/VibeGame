# Squat Smash

A 90-second solo game in hall slot 5. Real squats, seen by the webcam, damage blocky monsters.
Video never leaves the browser. Scores are saved in the browser only and do not affect hall profiles.

## Your Teachable Machine model

The game works without a model by measuring joint angles. To use your own:

1. At https://teachablemachine.withgoogle.com/train/pose create five classes named **Standing**,
   **Good squat**, **Half squat**, **Leaning** and **Neutral**.
   Any other class name becomes its own move.
2. Record about 200 samples of each, side-on, with different people, clothes and distances.
3. Train it, then choose **Export Model → Upload my model** and copy the link.
4. Paste the link on the game's menu to try it. To make it the default, set `MODEL_URL` in `config.js`.

Thresholds for confidence, depth, lean and match length are also in `config.js`.

## Video studio

`studio.html` analyzes uploaded videos and trains the model. Everything runs in the browser.

- **Analyze:** choose a side-on video of up to 5 minutes to get rep counts, depth, tempo and timestamps.
- **Train:** correct the labels, add the video to the training set, repeat with other people, then train.
  Start from a new model, or fine-tune the selected one at a low learning rate.
- **Other moves:** add a name such as Lunge or Tree pose, mark where it happens with **Start here** and
  **End here**, and apply the label. Label Standing or Neutral too. If the automatic squat labels get in
  the way, choose **Nothing, I will label it myself** before analyzing. A trained model finds these moves
  in new videos and in the game, where each one counts when you leave it after at least half a second.
- Fine-tuning can add moves to an existing model, but needs samples of every pose it already knows.
- The model sees single frames, so choose moves with a distinct held position.
- **Expert match:** analyze an expert's video, check its labels and choose **Save as expert example**.
  Every later video and live match is scored from 0 to 100% against the closest example, with the main
  correction, such as "Bend your knees, about 20°". It compares joint angles through the whole movement,
  so height, speed and facing direction do not matter, but the camera angle should be similar. In the
  game a closer match does more damage, and combos need 60%.
- Expert examples, samples and the trained model stay in that browser. To share the model with every player, use
  **Download trained model**, put its three files (and `experts.json` from
  **Download expert examples**) in `squat/model/` and set `MODEL_URL` to `'./model/'`.

Front-on videos are not measured reliably, because knee bend is hidden from that angle.

## Run and test

```sh
npx serve squat        # or: python3 -m http.server 8080 -d squat
npm run test:squat
```

**Try without camera**: hold Space, ↓ or the screen to squat, release early for a half squat, or hold L to lean.

## Hosting

`vibegame-squat` in `render.yaml` is a free Render static site that publishes this folder. If the
service gets a different address, update slot 5 in `game-catalog.json` and `game.js`.
