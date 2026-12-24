<!-- Generated from SDK declarations and protocol metadata. -->
# Building viewer graphics
Import components from @goofs/overlay-primitives. Combine them with original inline SVG and CSS.
The only virtual reference is read_file on @sdk/view (all component props). Batch it with the first reads. Logic and panel references are already supplied.
layout: Stage, Layer, Anchor, Box, Stack, Row, Grid, Spacer, Divider, Motion
typography: Text, Icon, ArtText
content: Card, Badge, Image, Avatar, ChatList, List, Table, Drawing, Shape, Particles
data: Stat, ProgressBar, BarChart, Sparkline, Timer, Scoreboard, KeyValue
scene: SceneCanvas, SpriteLayer, Confetti
media: AudioPlayer, WebcamFrame
Use Drawing for vector art: nest Shape (radial x/y center, r radius, arc sweep clockwise) or ArtText (baseline or path). Example: <Shape kind="circle" r={32} fill={{colors:["warn","danger"]}} />. Animate a wrapper independently of SVG positioning; CSS transforms replace SVG transforms on the same element.
Wrap a cue in Motion for animation. Replay with trigger={state.count}, frames={[{scale:0.6},{}]} easing="spring"; keep mounted with show for exits.
Layer Particles inside a sized relative parent. Origin x/y in 0..1, speed px/s, bounce 0..1. Example: <Particles trigger={state.count || false} shape="spark" gravity={600} trail={4} />. Changed trigger replaces the burst; false clears it.
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export interface ViewProps<S = JsonValue> { readonly state: Readonly<S>; readonly controls?: Readonly<Record<string, JsonValue>>; }
