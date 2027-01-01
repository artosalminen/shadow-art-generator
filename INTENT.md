# Intention: Shadow Art Generator

## What we are making

Shadow art: a light sits in the middle of a scatter of blocks on a plate. Lit off, it looks
like random offcuts. Lit on, the shadows of the blocks join up into a recognisable
silhouette, such as a bird, a horse or a face.

This tool turns an **SVG silhouette** into a **3D printable shadow art piece**: a flat base
plate with blocks rising from it and a hole for a light. It runs as a web site, shows how the
shadow will look before anything is printed, and exports a file for Bambu Studio.

## Who it is for

Someone with a (Bambu Lab) 3D printer and an SVG, who doesn't want to work out the geometry.

## What the user can do

1. Load an SVG, or start from a built-in silhouette.
2. Choose the finished size of the print. It is always one plate.
3. Choose the light: hole size, light height, and how far the light's body sticks up.
4. See the shadow, and preview it with the light at other heights than the designed one.
5. Move, rotate, resize, add and delete blocks, and watch the shadow follow.
6. Pick the colours of the base and the blocks.
7. Download a 3MF for Bambu Studio (STL as a fallback).
8. Share a design as a link.

## Decisions

| Topic | Decision |
| --- | --- |
| Block look | Irregular "scrap" chunks, but the edge that draws the outline is carved to match it |
| Moving a block | Refits by default: height and shape change so the shadow still meets the outline. Refit can be switched off to move the block as a rigid piece and see the shadow distort |
| Size | One plate, any size the user chooses. Warn when it doesn't fit the selected printer bed; never split |
| Light | 5 mm LED on a printed pole is the default. LED tea candle and E14 socket are presets. Everything is adjustable. The tool explains how to make a clear LED shine to the sides |
| Hole | A plain through hole. The light is standard hardware; only the LED pole is printed |
| LED pole | A bare LED gets a printed pole as a separate download: LED hole on top (5.4 mm), two leg holes (modelled 0.4 mm wider than set, because 1 mm holes printed too tight), Dupont connectors inside. Default glow is 19 mm above the plate; all measures adjustable |
| Supports | Never needed: every block is a vertical, flat-topped prism standing on the plate |
| Colours | One 3MF, two parts, two filaments. Without an AMS, one filament change at the top of the plate gives the same result, and the tool states the height |
| Frame | None. The user frames the plate |
| Share link | The whole design, blocks included, compressed into the URL fragment (`#s=`). No server. A built-in picture goes by its name; an own SVG goes in the link |
| Hosting | Static site on GitHub Pages at <https://slmnn.fi/shadow-art-generator/>. No server; the SVG never leaves the browser |

## The geometry it rests on

Take the light as a point at height `H` above the plate. A block edge at height `h`, at
distance `r` from the light, throws its shadow to

    R = r * k,   where k = H / (H - h)

So a flat-topped block magnifies its own footprint by `k`, away from the light. Its whole
shadow is the footprint swept from scale 1 to scale `k`. Therefore:

- To draw a piece of outline, use that piece **shrunk by `k`** as the block's outer face.
- A block is allowed only where every point of that sweep stays inside the silhouette. The
  allowed region is the silhouette minus its outside swept towards the light. Cutting each
  chunk to that region means a block **cannot** spill shadow outside the picture. This also
  handles concave shapes, holes and separate islands.
- Changing the light height only rescales the block heights. The layout stays.

## Known physical limits (the tool should say so, not hide it)

- The area around the light stays lit. That is part of the look.
- A real light is not a point. The wider the glow and the closer a block is to the light, the
  softer its edge: blur is about `glow width * (k - 1)`.
- A candle body that sticks up blocks its own light, leaving a dark disc around it with radius
  `body radius * H / (H - body height)`. Outline inside that disc cannot be drawn.
- A low light grazes the plate, so far corners are dim. Room light washes out the shadow.

## Success looks like

- With the design light height, no block shadow falls outside the silhouette, and nearly all
  of the outline is drawn.
- The exported 3MF opens in Bambu Studio as one object with two coloured parts, and slices
  without supports.
- Someone else can recognise the picture when the light is on.

## Not in scope

Printed frames, wiring, holders for lights other than the LED, plates split into tiles, accounts or a backend.
