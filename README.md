# Swarm explorer

**Try it live: [swarm-explorer-black.vercel.app](https://swarm-explorer-black.vercel.app)**

A swarm of small robots enters a building it has never seen, maps it as a team, and reports what is wrong: cracks, blocked paths, missing safety gear and hidden rooms. It all runs live in the browser.

![Twenty robots mapping a warehouse, then the 3D view, the inspection history and the crack check](docs/demo.gif)

The robots and the buildings are simulated. The camera scan and the crack check work on real pictures.

## What you can do with it

- **Watch the swarm work.** Pick a place and the number of robots, then press play. Replay any moment, or see the result in 3D.
- **Make it harder.** Break robots, draw walls in front of them, or shorten their radio range, and see how much time it costs.
- **Scan a real place.** Point your camera at a floor plan, or turn once on the spot in a room. The app makes a rough map and sends the swarm in.
- **Check a wall for cracks.** A small AI marks where it sees a crack and says how sure it is.
- **Follow a site over time.** Save inspections and see what is new, what got worse and what is gone. Teams have admins, inspectors and managers.

| Inspection history | Crack check |
|---|---|
| ![A crack that grew from 7 to 11 mm over three visits](docs/history.jpg) | ![The AI marking a crack on a computer-drawn wall](docs/crack-ai.jpg) |

## How it works

1. **Look.** Each robot has a simulated laser scanner that sees walls around it, up to a few metres.
2. **Remember.** Each robot keeps its own map of what it has seen.
3. **Share.** Robots in radio range swap maps. The newest information wins, so any order of swapping gives the same map.
4. **Choose.** The edges between known and unknown are the places worth visiting. Robots bid for them, and the best bid goes. This keeps them from all heading to the same corner.
5. **Inspect.** Doubtful spots get a second look, and every problem gets a risk score so the worst is fixed first.

There is no central computer in the simulation. If a robot breaks or loses signal, the others carry on.

## Results

Average time to map 95% of a building, over 20 simulated buildings with 20 robots:

| Way of choosing where to go | Time |
|---|---|
| Teamwork (bidding) | **45.3 s** |
| Learned by practice | 46.8 s |
| Each robot goes to the nearest edge | 54.9 s |
| Random walk | 397.9 s (10 of 20 runs were still not finished at 600 s) |

One robot needs 308.9 s, and twenty need 45.3 s. Run `npm run benchmark` to repeat these.

The crack AI was tested on 24 road photos it had never seen. It found 91% of the cracked squares, and 92% of the squares it marked really were cracks (4-pixel squares, one square of tolerance). On 300 computer-drawn walls without cracks, it raised a false alarm on 14.

## What it cannot do yet

- The room scan has only been tested on computer-made videos, not in a real room.
- The crack AI learned from road cracks, so walls are harder for it, and cables can fool it. A person should always check.
- The learned strategy does not beat the hand-written one.
- The risk scores are our own rules of thumb, not a safety standard.

## Run it yourself

It is plain HTML, CSS and JavaScript, so there is nothing to build. You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm start            # opens a local server
npm test             # 26 tests
npm run benchmark    # repeats the results above
npm run train        # teaches the learned strategy again
```

To put it online, import the repository in Vercel. No settings are needed.

**Accounts** use [Supabase](https://supabase.com). To use your own project, run the file in `supabase/migrations`, then put your project address and publishable key in `src/config.js`. That key is meant to be public: the database rules decide who can see what. Set the Site URL in Supabase to your web address, so that sign-up emails link back to the app.

## Where things are

| Folder | What is in it |
|---|---|
| `src/` | The app. `swarm.js` runs the robots, `strategies.js` decides where they go, `scanner.js` is the camera, `crack-ai.js` finds cracks, `sites.js` is the login and history |
| `model/` | The trained crack AI (24 KB) |
| `training/` | The Python code that trained it |
| `scripts/` | The benchmark and the strategy training |
| `supabase/` | The database tables and the privacy rules |
| `tests/` | Automatic tests |

## Privacy

Camera pictures are read on your device. When you save an inspection, the app stores the map, the list of problems, and a small photo of each crack the AI found in your pictures. Only people in that team can open them. You can delete your account from the app.

## Built with

[three.js](https://threejs.org) for the 3D view, [Supabase](https://supabase.com) for accounts and data, and the fonts Chakra Petch and Exo 2 from Google Fonts. The crack AI was trained with JAX.

Ideas from:

- B. Yamauchi, *A frontier-based approach for autonomous exploration*, 1997
- W. Burgard and others, *Coordinated multi-robot exploration*, 2005
- I. Ulrich and I. Nourbakhsh, *Appearance-based obstacle detection with monocular color vision*, 2000
- D. Bradley and G. Roth, *Adaptive thresholding using the integral image*, 2007

**Training photos:** [CrackForest](https://github.com/cuilimeng/CrackForest-dataset), from Y. Shi and others, *Automatic road crack detection using random structured forests*, 2016. The dataset allows non-commercial research only, so the trained model in `model/` should not be used in a paid product. The photos themselves are not in this repository.
