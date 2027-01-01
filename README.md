# Shadow Art Generator

Turn an SVG silhouette into 3D printable shadow art: a plate of scattered blocks around a light.
Switched off, it looks like offcuts. Switched on, the shadows form the picture.

**Web app: <https://slmnn.fi/shadow-art-generator/>**. It runs entirely in your browser; your SVG
is never uploaded.

![screenshot](docs/screenshot.png)

## Using it

1. Pick a silhouette or load an SVG. Solid shapes work best. White areas are cut out.
2. Set the plate size, then the light. **Measure your own light**: how high its glow is above the
   plate, and how far its body sticks up.
3. Drag blocks around. By default each block is recut so its shadow still meets the outline. Turn
   off *Refit blocks* to move one as a rigid piece. Drag the light to move the hole.
4. Try *Preview light height* to see what a higher or lower light does to the same print. It moves
   the whole light, body included.
5. Download the 3MF and open it in Bambu Studio. No supports. Without an AMS, add one filament
   change at the layer the tool gives.
6. **Copy share link** puts the whole design in the link, after `#s=`. It is compressed. The part
   after `#` is never sent to the server. Opening a link shows that design. It does not replace
   the design saved in your browser until you change something. A link is about 6k characters, so
   some chat apps may cut it.

**LED on a pole:** this is the default light. You also get a holder as a separate file. The
LED sits in a hole at the top, its legs go through two small holes into Dupont connectors inside the
pole, and the wires leave at the back. The pole goes through the plate from behind and stops at its
flange. Use a wide-angle or diffused LED.

**Make a clear LED shine to the sides.** The shadow needs light that goes sideways and down onto the
plate. A clear 5 mm LED sends most of its light straight up. To change that:

1. File the top flat. Remove the round tip, 1 to 2 mm. Don't go deeper: the chip and its thin wire
   sit lower down.
2. Sand the whole lens with 400 to 600 grit paper. Rough plastic spreads the light in all directions.
3. Cover the flat top with a small disc of aluminium tape, or three or four coats of silver nail
   polish, or white paint. Light that hits it goes back down and out through the sides.
4. Test it in a dark room, standing on white paper. You want an even, bright ring around it and little
   light above.

Sand wet or outside, and don't breathe the dust. Measure the glow height again afterwards: the
brightest part moves down a little. Set *Glow width* to the width of the part that glows. A wider glow
gives softer shadows.

The light goes in from behind and needs something to hold it, such as the back of a box frame.
**Use LED lights only.** A real flame or a hot bulb will melt the print.

| Keys | |
| --- | --- |
| Arrows | Move the selected block 1 mm |
| `[` `]` | Rotate |
| Delete | Remove |
| Ctrl+Z, Ctrl+Y | Undo, redo |

## How it works

With the light at height `H`, a block of height `h` magnifies its own footprint by `H / (H - h)`.
Each random chunk is cut so that this magnified shadow stays inside the silhouette, and touches its
edge. See [INTENT.md](INTENT.md) for the goals, decisions and geometry.

The preview projects the shadows exactly, softened by the width of the glow. Brightness is
approximate, and light bouncing between surfaces is not simulated.

## Development

```sh
npm install
npm run dev     # local server
npm test        # geometry, watertight meshes, export
npm run build   # static site in dist/
```

Pushing to `main` tests, builds and publishes the site. `src/core` holds the geometry and export
code, `src/scene.ts` the 3D preview and `src/main.ts` the interface.

MIT licensed, except `src/samples/butterfly.svg`, `raven.svg` and `swallow.svg`: they are traced from
[Vecteezy.com](https://www.vecteezy.com/) images under the Vecteezy Free License, which requires this credit.
