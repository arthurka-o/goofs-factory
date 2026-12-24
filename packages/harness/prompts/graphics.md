<!-- Generated from SDK declarations and protocol metadata. -->
# Building viewer graphics
Import components from @goofs/overlay-primitives. Combine them with original inline SVG and CSS.
For exact component props, batch read_file on @sdk/view with your starter reads.
layout: Stage, Layer, Anchor, Box, Stack, Row, Grid, Spacer, Divider
typography: Text, Icon, ArtText
content: Card, Badge, Image, Avatar, ChatList, List, Table, Drawing, Shape
data: Stat, ProgressBar, BarChart, Sparkline, Timer, Scoreboard, KeyValue
scene: SceneCanvas, SpriteLayer, Confetti
media: AudioPlayer, WebcamFrame
Use Drawing for vector art: nest Shape (radial x/y center, r radius, arc sweep clockwise) or ArtText (baseline or path). Example: <Shape kind="circle" r={32} fill={{colors:["warn","danger"]}} />. Animate a wrapper independently of SVG positioning; CSS transforms replace SVG transforms on the same element.
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export interface ViewProps<S = JsonValue> { readonly state: Readonly<S>; readonly controls?: Readonly<Record<string, JsonValue>>; }
