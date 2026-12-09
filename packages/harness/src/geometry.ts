/** Just enough geometry to place a glyph: a path's painted box, and the transforms that put it on the canvas. */

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** `[a, b, c, d, e, f]`, applied as `x' = ax + cy + e`, `y' = bx + dy + f`. */
export type Matrix = [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function apply(matrix: Matrix, point: Point): Point {
  return {
    x: matrix[0] * point.x + matrix[2] * point.y + matrix[4],
    y: matrix[1] * point.x + matrix[3] * point.y + matrix[5],
  };
}

/** `outer` then `inner`, the order an SVG transform list reads in. */
export function multiply(outer: Matrix, inner: Matrix): Matrix {
  return [
    outer[0] * inner[0] + outer[2] * inner[1],
    outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3],
    outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
    outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
  ];
}

const NUMBER = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;
const numbers = (text: string): number[] => (text.match(NUMBER) ?? []).map(Number);

/** A transform list as one matrix. An unrecognised function contributes nothing rather than throwing. */
export function parseTransform(transform: string): Matrix {
  let matrix = IDENTITY;
  const call = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;

  while ((match = call.exec(transform)) !== null) {
    const name = match[1].toLowerCase();
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = numbers(match[2]);
    let step: Matrix = IDENTITY;
    if (name === "translate") step = [1, 0, 0, 1, a, b];
    else if (name === "scale") step = [a, 0, 0, b === 0 ? a : b, 0, 0];
    else if (name === "rotate") {
      const radians = (a * Math.PI) / 180;
      const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
      const turn: Matrix = [cos, sin, -sin, cos, 0, 0];
      step =
        match[2].trim().split(/[\s,]+/).length > 1
          ? multiply(multiply([1, 0, 0, 1, b, c], turn), [1, 0, 0, 1, -b, -c])
          : turn;
    } else if (name === "matrix") step = [a, b, c, d, e, f];
    else if (name === "skewX") step = [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0];
    else if (name === "skewY") step = [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0];
    matrix = multiply(matrix, step);
  }
  return matrix;
}

/** One box per subpath, with an arc's bulge included so the box holds what is painted. */
export function pathBoxes(d: string): Box[] {
  return tracePath(d)
    .map(boxOf)
    .filter((box): box is Box => box !== null);
}

interface Arc {
  rx: number;
  ry: number;
  rotation: number;
  large: boolean;
  sweep: boolean;
}

const TAU = Math.PI * 2;
const EPSILON = 1e-9;

/** Where an arc reaches its extremes, from the endpoint parameterisation the path gives it. */
function arcExtrema(from: Point, arc: Arc, to: Point): Point[] {
  const { rotation, large, sweep } = arc;
  if (arc.rx === 0 || arc.ry === 0 || (from.x === to.x && from.y === to.y)) return [];

  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;

  let rx = Math.abs(arc.rx);
  let ry = Math.abs(arc.ry);
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    const grow = Math.sqrt(lambda);
    rx *= grow;
    ry *= grow;
  }

  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  if (denominator === 0) return [];
  const ratio = Math.max(0, rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1);
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(ratio / denominator);
  const cxp = (factor * rx * y1) / ry;
  const cyp = (-factor * ry * x1) / rx;
  const cx = cos * cxp - sin * cyp + (from.x + to.x) / 2;
  const cy = sin * cxp + cos * cyp + (from.y + to.y) / 2;

  const start = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx);
  let span = Math.atan2((-y1 - cyp) / ry, (-x1 - cxp) / rx) - start;
  if (sweep && span < 0) span += TAU;
  else if (!sweep && span > 0) span -= TAU;

  const onArc = (angle: number): boolean => {
    let offset = angle - start;
    if (span < 0) offset = -offset;
    offset = ((offset % TAU) + TAU) % TAU;
    return offset <= Math.abs(span) + EPSILON;
  };
  const at = (angle: number): Point => ({
    x: cx + rx * Math.cos(angle) * cos - ry * Math.sin(angle) * sin,
    y: cy + rx * Math.cos(angle) * sin + ry * Math.sin(angle) * cos,
  });

  const xAngle = Math.atan2(-ry * sin, rx * cos);
  const yAngle = Math.atan2(ry * cos, rx * sin);
  return [xAngle, xAngle + Math.PI, yAngle, yAngle + Math.PI].filter(onArc).map(at);
}

/** A path as points per subpath, with an arc's extremes; smooth curves mirror their control point. */
function tracePath(d: string): Point[][] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  const subpaths: Point[][] = [];
  let points: Point[] = [];
  let index = 0;
  let command = "";
  let current: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  let cubic: Point | null = null;
  let quadratic: Point | null = null;

  const next = (): number => Number(tokens[index++]);

  while (index < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[index])) command = tokens[index++];
    if (command === "" || /^[zZ]$/.test(command)) {
      current = start;
      cubic = quadratic = null;
      continue;
    }
    const relative = command === command.toLowerCase();
    const kind = command.toUpperCase();
    const origin = current;
    const point = (): Point => {
      const x = next();
      const y = next();
      return relative ? { x: origin.x + x, y: origin.y + y } : { x, y };
    };
    const mirror = (control: Point | null): Point =>
      control === null
        ? origin
        : { x: 2 * origin.x - control.x, y: 2 * origin.y - control.y };

    if (kind === "M") {
      if (points.length > 0) subpaths.push(points);
      points = [];
      current = point();
      start = current;
      points.push(current);
      // Further coordinate pairs after a moveto are linetos.
      command = relative ? "l" : "L";
      cubic = quadratic = null;
    } else if (kind === "L") {
      current = point();
      points.push(current);
      cubic = quadratic = null;
    } else if (kind === "H") {
      const x = next();
      current = { x: relative ? origin.x + x : x, y: origin.y };
      points.push(current);
      cubic = quadratic = null;
    } else if (kind === "V") {
      const y = next();
      current = { x: origin.x, y: relative ? origin.y + y : y };
      points.push(current);
      cubic = quadratic = null;
    } else if (kind === "C" || kind === "S") {
      // A relative control point is measured from where the command started, not from the last one.
      const first: Point = kind === "C" ? point() : mirror(cubic);
      const second = point();
      current = point();
      points.push(first, second, current);
      cubic = second;
      quadratic = null;
    } else if (kind === "Q" || kind === "T") {
      const control: Point = kind === "Q" ? point() : mirror(quadratic);
      current = point();
      points.push(control, current);
      quadratic = control;
      cubic = null;
    } else if (kind === "A") {
      const arc: Arc = {
        rx: next(),
        ry: next(),
        rotation: next(),
        large: next() !== 0,
        sweep: next() !== 0,
      };
      const end = point();
      points.push(...arcExtrema(origin, arc, end));
      current = end;
      points.push(end);
      cubic = quadratic = null;
    } else {
      break;
    }
  }
  if (points.length > 0) subpaths.push(points);
  return subpaths;
}

export function boxOf(points: Point[]): Box | null {
  if (points.length === 0) return null;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

export function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  return {
    x1: Math.min(...boxes.map((box) => box.x1)),
    y1: Math.min(...boxes.map((box) => box.y1)),
    x2: Math.max(...boxes.map((box) => box.x2)),
    y2: Math.max(...boxes.map((box) => box.y2)),
  };
}
