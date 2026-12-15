/**
 * Fidma document schema: the contract every track builds on.
 *
 * A file is one Yjs document (ADR 0003). This module describes what is in it
 * as plain TypeScript types, plus the pure helpers that every reader needs to
 * agree on: sibling order (fractional indexes) and how the node tree is
 * derived from `parentId`, including the repair of orphans and cycles.
 *
 * Yjs layout (see docs/adr/0003-yjs-document-model.md):
 *
 *   doc.getMap('meta')   schemaVersion: number, plus file settings (FileMeta)
 *   doc.getArray('pages') ordered list of page node ids
 *   doc.getMap('nodes')  Y.Map<NodeId, Y.Map<unknown>>, one map per node;
 *                        its keys are the fields of the node types below
 *   doc.getMap('styles')               Y.Map<StyleId, Style>          (S-05)
 *   doc.getMap('variables')            Y.Map<VariableId, Variable>    (S-05)
 *   doc.getMap('variableCollections')  Y.Map<id, VariableCollection>  (S-05)
 *   doc.getMap('libraries')            Y.Map<fileId, LibrarySnapshot> (S-06)
 *                        records are plain JSON values, replaced whole
 *
 * Field values in a node map are plain JSON values. Compound values (fills,
 * strokes, effects, vector networks, text runs, overrides) are replaced whole,
 * never edited in place, so a concurrent edit to the same field is last
 * writer wins and never leaves a half-merged value.
 *
 * Changing this file is a contract change: it goes in its own pull request,
 * bumps SCHEMA_VERSION when stored data changes shape, and adds a migration.
 * Additive, optional fields with a default in NODE_DEFAULTS do not need a
 * bump.
 */
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'

/** Version of the stored layout. Stored in `meta.schemaVersion`. */
export const SCHEMA_VERSION = 1

/** Names of the top-level shared types in the Yjs document. */
export const DOC_KEYS = {
  meta: 'meta',
  pages: 'pages',
  nodes: 'nodes',
  styles: 'styles',
  variables: 'variables',
  variableCollections: 'variableCollections',
  libraries: 'libraries',
} as const

/**
 * The shared maps that hold records (styles, variables, libraries) rather
 * than nodes. Each value is one plain JSON record with an `id`, replaced
 * whole on every write.
 */
export const RECORD_KEYS = ['styles', 'variables', 'variableCollections', 'libraries'] as const
export type RecordKey = (typeof RECORD_KEYS)[number]

// ---------------------------------------------------------------------------
// Basic values
// ---------------------------------------------------------------------------

/** Node ids are random, URL-safe strings, unique within a file. */
export type NodeId = string

/** Fractional index: a string that sorts siblings by plain string compare. */
export type FractionalIndex = string

/** Colour with channels from 0 to 1 (sRGB). */
export interface Color {
  r: number
  g: number
  b: number
  a: number
}

export interface Vec2 {
  x: number
  y: number
}

/** Affine transform [[a, c, e], [b, d, f]] as used by Canvas 2D. */
export type Transform = [a: number, b: number, c: number, d: number, e: number, f: number]

export type BlendMode =
  | 'normal'
  | 'darken'
  | 'multiply'
  | 'color-burn'
  | 'lighten'
  | 'screen'
  | 'color-dodge'
  | 'overlay'
  | 'soft-light'
  | 'hard-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'

// ---------------------------------------------------------------------------
// Paints, strokes and effects
// ---------------------------------------------------------------------------

export interface SolidPaint {
  type: 'solid'
  color: Color
  /** Paint opacity, multiplied with the colour's alpha. */
  opacity: number
  visible: boolean
  blendMode?: BlendMode
}

export interface ColorStop {
  /** Position along the gradient, 0 to 1. */
  position: number
  color: Color
}

export interface GradientPaint {
  type: 'linear-gradient' | 'radial-gradient' | 'angular-gradient' | 'diamond-gradient'
  /** Stops in ascending position order. */
  stops: ColorStop[]
  /**
   * Maps the unit gradient space (start at 0,0.5, end at 1,0.5) to the
   * node's unit box (0,0 top left, 1,1 bottom right).
   */
  transform: Transform
  opacity: number
  visible: boolean
  blendMode?: BlendMode
}

export type ImageScaleMode = 'fill' | 'fit' | 'crop' | 'tile'

export interface ImagePaint {
  type: 'image'
  /** Content hash of the asset in server storage (F-09). */
  assetHash: string
  scaleMode: ImageScaleMode
  /** For crop: maps the image to the node's unit box. */
  transform?: Transform
  /** For tile: scale of one tile. */
  tileScale?: number
  opacity: number
  visible: boolean
  blendMode?: BlendMode
}

export type Paint = SolidPaint | GradientPaint | ImagePaint

export type StrokeAlign = 'inside' | 'center' | 'outside'
export type StrokeCap = 'none' | 'round' | 'square' | 'arrow-lines' | 'arrow-equilateral'
export type StrokeJoin = 'miter' | 'bevel' | 'round'

export interface ShadowEffect {
  type: 'drop-shadow' | 'inner-shadow'
  color: Color
  offset: Vec2
  radius: number
  spread: number
  visible: boolean
  blendMode?: BlendMode
}

export interface BlurEffect {
  type: 'layer-blur' | 'background-blur'
  radius: number
  visible: boolean
}

export type Effect = ShadowEffect | BlurEffect

export type ExportFormat = 'png' | 'jpg' | 'svg' | 'pdf'

export interface ExportSetting {
  format: ExportFormat
  /** Scale for raster formats, 1 to 4. */
  scale: number
  suffix: string
}

// ---------------------------------------------------------------------------
// Prototyping (O-03)
// ---------------------------------------------------------------------------

/** What starts an interaction. While hovering, the destination shows only until the pointer leaves. */
export type PrototypeTrigger = 'click' | 'hover'

export type TransitionType = 'instant' | 'dissolve' | 'slide-in' | 'push'
export type TransitionDirection = 'left' | 'right' | 'up' | 'down'
export type TransitionEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out'

export interface PrototypeTransition {
  type: TransitionType
  /** Where a slide or push comes from; ignored by instant and dissolve. */
  direction: TransitionDirection
  durationMs: number
  easing: TransitionEasing
}

export type OverlayPosition = 'center' | 'top' | 'bottom' | 'left' | 'right'

export type PrototypeAction =
  /** Shows another top-level frame instead of the current one. */
  | { type: 'navigate'; destinationId: NodeId; transition: PrototypeTransition }
  /** Shows a top-level frame on top of the current one. */
  | {
      type: 'overlay'
      destinationId: NodeId
      position: OverlayPosition
      /** Clicking outside the overlay closes it. */
      closeOnOutsideClick: boolean
      /** Dims what is under the overlay. */
      background: boolean
      transition: PrototypeTransition
    }
  /** Closes the topmost overlay. */
  | { type: 'close-overlay' }
  /** Goes back to the previous frame. */
  | { type: 'back' }

/**
 * One interaction of a node: a trigger and what it does. A destination that
 * no longer exists, or is not a top-level frame, is ignored by players; the
 * reaction is kept so an undo of the delete brings the link back.
 */
export interface Reaction {
  trigger: PrototypeTrigger
  action: PrototypeAction
}

/** A starting point of a prototype on a page: a top-level frame with a name. */
export interface PrototypeFlow {
  id: string
  name: string
  startNodeId: NodeId
}

/** Device frame drawn around the prototype when presenting (O-04); 'none' for none. */
export type PrototypeDevice = 'none' | 'phone' | 'tablet' | 'desktop'

export const DEFAULT_TRANSITION: PrototypeTransition = { type: 'instant', direction: 'left', durationMs: 300, easing: 'ease-out' }

/** Per-corner radius: top left, top right, bottom right, bottom left. */
export type CornerRadii = [tl: number, tr: number, br: number, bl: number]

// ---------------------------------------------------------------------------
// Vector networks
// ---------------------------------------------------------------------------

export interface VectorVertex {
  x: number
  y: number
  /** Corner radius applied at this vertex. */
  cornerRadius?: number
  strokeCap?: StrokeCap
}

export interface VectorSegment {
  /** Indexes into `vertices`. */
  start: number
  end: number
  /** Bézier tangents relative to the start and end vertex; 0,0 for lines. */
  tangentStart: Vec2
  tangentEnd: Vec2
}

export type WindingRule = 'nonzero' | 'evenodd'

export interface VectorRegion {
  windingRule: WindingRule
  /** Each loop is a list of segment indexes forming a closed path. */
  loops: number[][]
  /** Fills for this region; when absent the node's fills are used. */
  fills?: Paint[]
}

/**
 * A vector network, in the node's local coordinates (0,0 is the node's top
 * left before rotation). Unlike a path, a vertex can join more than two
 * segments.
 */
export interface VectorNetwork {
  vertices: VectorVertex[]
  segments: VectorSegment[]
  regions: VectorRegion[]
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export type TextAlign = 'left' | 'center' | 'right' | 'justify'
export type TextVerticalAlign = 'top' | 'middle' | 'bottom'
/** How the text box sizes itself: grow in width, grow in height, or fixed. */
export type TextAutoResize = 'width' | 'height' | 'none'
export type TextCase = 'original' | 'upper' | 'lower' | 'title'
export type TextDecoration = 'none' | 'underline' | 'strikethrough'

export type LineHeight = { unit: 'auto' } | { unit: 'px' | 'percent'; value: number }
export type LetterSpacing = { unit: 'px' | 'percent'; value: number }

export interface TextStyle {
  fontFamily: string
  /** CSS weight, 100 to 900. */
  fontWeight: number
  italic: boolean
  fontSize: number
  lineHeight: LineHeight
  letterSpacing: LetterSpacing
  textCase: TextCase
  textDecoration: TextDecoration
  /** When absent, the node's fills are used. */
  fills?: Paint[]
}

/** A styled range of characters, in UTF-16 code units, end exclusive. */
export interface TextRun {
  start: number
  end: number
  style: Partial<TextStyle>
}

export type ListType = 'none' | 'bullet' | 'number'

/** Paragraph settings for one line range of the text (lists, E-05). */
export interface ParagraphStyle {
  start: number
  end: number
  listType: ListType
  indent: number
}

// ---------------------------------------------------------------------------
// Constraints and auto layout (S-03, S-04)
// ---------------------------------------------------------------------------

/**
 * How a child follows its parent frame when the frame is resized: keep the
 * distance to the left/top (min), to the right/bottom (max), stay centred,
 * keep both distances (stretch), or scale with the frame.
 */
export type ConstraintType = 'min' | 'max' | 'center' | 'stretch' | 'scale'

export interface Constraints {
  horizontal: ConstraintType
  vertical: ConstraintType
}

/** Direction of an auto layout frame; 'none' is a plain frame. */
export type LayoutMode = 'none' | 'horizontal' | 'vertical'
/** Placement of children along the layout direction. */
export type LayoutAlign = 'min' | 'center' | 'max' | 'space-between'
/** Placement of children across the layout direction. */
export type LayoutCounterAlign = 'min' | 'center' | 'max'
/**
 * Size of a node in one axis: fixed, hug its content (auto layout frames
 * and text), or fill the space of its auto layout parent.
 */
export type LayoutSizing = 'fixed' | 'hug' | 'fill'
/** Whether a child of an auto layout frame takes part in the layout. */
export type LayoutPositioning = 'auto' | 'absolute'

/** Fields of nodes that can lay out their children automatically. */
export interface AutoLayoutFields {
  layoutMode: LayoutMode
  /** Wrap children onto new rows (horizontal layouts only). */
  layoutWrap: boolean
  /** Gap between children along the layout direction. */
  itemSpacing: number
  /** Gap between wrapped rows. */
  counterAxisSpacing: number
  paddingTop: number
  paddingRight: number
  paddingBottom: number
  paddingLeft: number
  primaryAxisAlignItems: LayoutAlign
  counterAxisAlignItems: LayoutCounterAlign
}

/** A layout grid drawn over a frame (S-05 grid styles). */
export interface LayoutGrid {
  pattern: 'grid' | 'columns' | 'rows'
  /** Cell size for grids; column or row size when alignment is not stretch. */
  sectionSize: number
  /** Number of columns or rows. */
  count: number
  gutterSize: number
  /** Margin from the frame edge (min, max) or offset (center). */
  offset: number
  alignment: 'min' | 'center' | 'max' | 'stretch'
  color: Color
  visible: boolean
}

// ---------------------------------------------------------------------------
// Styles and variables (S-05)
// ---------------------------------------------------------------------------

export type StyleId = string
export type VariableId = string

export type StyleType = 'fill' | 'text' | 'effect' | 'grid'

interface BaseStyle {
  id: StyleId
  type: StyleType
  /** Slash separated, for grouping: "Brand/Primary". */
  name: string
  description: string
  /** Order in style lists. */
  index: FractionalIndex
}

/** Paints, used as a node's fills or strokes. */
export interface PaintStyle extends BaseStyle {
  type: 'fill'
  paints: Paint[]
}

export interface TypeStyle extends BaseStyle {
  type: 'text'
  style: TextStyle
}

export interface EffectStyle extends BaseStyle {
  type: 'effect'
  effects: Effect[]
}

export interface GridStyle extends BaseStyle {
  type: 'grid'
  grids: LayoutGrid[]
}

export type Style = PaintStyle | TypeStyle | EffectStyle | GridStyle

export type VariableType = 'color' | 'number' | 'string' | 'boolean'

/** A value that points at another variable. */
export interface VariableAlias {
  type: 'alias'
  id: VariableId
}

export type VariableValue = Color | number | string | boolean | VariableAlias

export interface VariableMode {
  id: string
  name: string
}

/** A group of variables that share modes (Light, Dark). */
export interface VariableCollection {
  id: string
  name: string
  modes: VariableMode[]
  defaultModeId: string
  index: FractionalIndex
}

export interface Variable {
  id: VariableId
  name: string
  collectionId: string
  type: VariableType
  /** One value per mode of the collection. */
  valuesByMode: Record<string, VariableValue>
  description: string
  index: FractionalIndex
}

/**
 * Fields a variable can be bound to (`boundVariables`): a node field such as
 * `width`, `opacity`, `itemSpacing`, `characters` or `visible`, or
 * `fills/<i>` and `strokes/<i>` for the colour of a solid paint.
 */
export type BoundVariables = Record<string, VariableId>

// ---------------------------------------------------------------------------
// Components (S-01, S-02)
// ---------------------------------------------------------------------------

/**
 * Separator in the paths of instance overrides and in the ids of nodes
 * derived from an instance: the node `b` inside the nested instance `a` of
 * the instance `I` is shown as `I;a;b`, and its override key is `a;b`.
 * Stored node ids never contain it.
 */
export const INSTANCE_PATH_SEPARATOR = ';'

/** Whether an id names a node derived from an instance (never stored). */
export function isDerivedId(id: NodeId): boolean {
  return id.includes(INSTANCE_PATH_SEPARATOR)
}

export type ComponentPropertyType = 'boolean' | 'text' | 'instance-swap' | 'variant'

export interface ComponentPropertyDefinition {
  type: ComponentPropertyType
  /** boolean for boolean, the text for text, a component id for instance swap, an option for variant. */
  defaultValue: string | boolean
  /** The options of a variant property, in order. */
  variantOptions?: string[]
}

/** Properties of a component or component set, by name. */
export type ComponentPropertyDefinitions = Record<string, ComponentPropertyDefinition>

/** Which component property drives a field of a node inside a component. */
export interface ComponentPropertyReferences {
  visible?: string
  characters?: string
  /** For nested instances: an instance-swap property. */
  mainComponent?: string
}

// ---------------------------------------------------------------------------
// Libraries (S-06)
// ---------------------------------------------------------------------------

/**
 * What a file published as a library, copied into a file that uses it, so
 * instances and styles from the library render without the network.
 */
export interface LibrarySnapshot {
  /** The library file. */
  id: string
  name: string
  /** Increases with every publish. */
  version: number
  publishedAt: string
  /** Published components and component sets with every node under them. */
  nodes: SceneNode[]
  styles: Style[]
  variables: Variable[]
  variableCollections: VariableCollection[]
}

/** The record types held in each record map. */
export interface RecordTypes {
  styles: Style
  variables: Variable
  variableCollections: VariableCollection
  libraries: LibrarySnapshot
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export const NODE_TYPES = [
  'page',
  'frame',
  'group',
  'rectangle',
  'ellipse',
  'line',
  'polygon',
  'star',
  'vector',
  'text',
  'image',
  'component',
  'component-set',
  'instance',
] as const

export type NodeType = (typeof NODE_TYPES)[number]

export function isNodeType(value: unknown): value is NodeType {
  return typeof value === 'string' && (NODE_TYPES as readonly string[]).includes(value)
}

/** Fields every node has. */
export interface BaseNode {
  id: NodeId
  type: NodeType
  /** Parent node id; null only for pages. */
  parentId: NodeId | null
  /** Order among siblings (see compareSiblings). */
  index: FractionalIndex
  name: string
  visible: boolean
  locked: boolean
}

export interface PageNode extends BaseNode {
  type: 'page'
  parentId: null
  backgroundColor: Color
  /** Starting points of the page's prototype, in order (O-03). */
  flows: PrototypeFlow[]
  /** Device the prototype is presented in (O-04). */
  prototypeDevice: PrototypeDevice
}

/** Fields of nodes that sit on a canvas. */
export interface SceneFields {
  /** Position of the node's top left in the parent's coordinates, before rotation. */
  x: number
  y: number
  width: number
  height: number
  /** Degrees, clockwise, around the node's top left. */
  rotation: number
  flipX: boolean
  flipY: boolean
  opacity: number
  blendMode: BlendMode
  /** When true this node masks its following siblings. */
  isMask: boolean
  effects: Effect[]
  exportSettings: ExportSetting[]
  /** How the node follows its parent frame when that is resized (S-04). */
  constraints: Constraints
  /** Inside an auto layout frame: in the flow, or placed freely (S-03). */
  layoutPositioning: LayoutPositioning
  layoutSizingHorizontal: LayoutSizing
  layoutSizingVertical: LayoutSizing
  /** Shared effect style; effects follow it while set (S-05). */
  effectStyleId: StyleId | null
  /** Fields bound to variables (S-05). */
  boundVariables: BoundVariables
  /** Variable modes chosen for this node and its descendants, by collection id. */
  explicitVariableModes: Record<string, string>
  /** Inside a component: fields driven by component properties (S-02). */
  componentPropertyReferences: ComponentPropertyReferences | null
  /** Prototype interactions, in order (O-03). */
  reactions: Reaction[]
}

/** Fields of nodes that are drawn with fills and strokes. */
export interface GeometryFields {
  fills: Paint[]
  strokes: Paint[]
  strokeWeight: number
  strokeAlign: StrokeAlign
  strokeCap: StrokeCap
  strokeJoin: StrokeJoin
  /** Dash and gap lengths; empty for a solid stroke. */
  strokeDashes: number[]
  /** Shared paint styles; fills and strokes follow them while set (S-05). */
  fillStyleId: StyleId | null
  strokeStyleId: StyleId | null
}

export interface CornerFields {
  /** One radius for all corners, or one per corner. */
  cornerRadius: number | CornerRadii
  /** iOS-style corner smoothing, 0 to 1. */
  cornerSmoothing: number
}

/** Fields of frame-like nodes: they clip, lay out and show grids. */
export interface ContainerFields extends AutoLayoutFields {
  clipsContent: boolean
  layoutGrids: LayoutGrid[]
  gridStyleId: StyleId | null
}

export interface FrameNode extends BaseNode, SceneFields, GeometryFields, CornerFields, ContainerFields {
  type: 'frame'
}

export interface GroupNode extends BaseNode, SceneFields {
  type: 'group'
}

export interface RectangleNode extends BaseNode, SceneFields, GeometryFields, CornerFields {
  type: 'rectangle'
}

export interface EllipseNode extends BaseNode, SceneFields, GeometryFields {
  type: 'ellipse'
  /** Arc in radians, for pie and donut shapes. Full ellipse by default. */
  arcStart: number
  arcEnd: number
  /** Inner radius as a ratio of the outer, 0 to 1. */
  innerRadius: number
}

/** A straight line from the node's origin along its width; height is 0. */
export interface LineNode extends BaseNode, SceneFields, GeometryFields {
  type: 'line'
  /** Caps at the start and end, for arrows. */
  startCap: StrokeCap
  endCap: StrokeCap
}

export interface PolygonNode extends BaseNode, SceneFields, GeometryFields, CornerFields {
  type: 'polygon'
  pointCount: number
}

export interface StarNode extends BaseNode, SceneFields, GeometryFields, CornerFields {
  type: 'star'
  pointCount: number
  /** Inner radius as a ratio of the outer, 0 to 1. */
  innerRadius: number
}

export interface VectorNode extends BaseNode, SceneFields, GeometryFields, CornerFields {
  type: 'vector'
  vectorNetwork: VectorNetwork
}

export interface TextNode extends BaseNode, SceneFields, GeometryFields {
  type: 'text'
  characters: string
  /** Style of the whole text; runs override parts of it. */
  style: TextStyle
  runs: TextRun[]
  paragraphs: ParagraphStyle[]
  textAlign: TextAlign
  textVerticalAlign: TextVerticalAlign
  autoResize: TextAutoResize
  /** Shared text style; `style` follows it while set (S-05). */
  textStyleId: StyleId | null
}

/** A placed image: a rectangle whose fill is an image paint. */
export interface ImageNode extends BaseNode, SceneFields, GeometryFields, CornerFields {
  type: 'image'
}

export interface ComponentNode extends BaseNode, SceneFields, GeometryFields, CornerFields, ContainerFields {
  type: 'component'
  description: string
  /** Boolean, text and instance-swap properties (in a set, the set holds them). */
  componentPropertyDefinitions: ComponentPropertyDefinitions
  /** In a component set: this variant's value of each variant property. */
  variantProperties: Record<string, string> | null
}

/** A frame that holds the variants (components) of one component set. */
export interface ComponentSetNode extends BaseNode, SceneFields, GeometryFields, CornerFields, ContainerFields {
  type: 'component-set'
  description: string
  /** Variant properties and the properties every variant shares. */
  componentPropertyDefinitions: ComponentPropertyDefinitions
}

/**
 * Overrides of an instance, keyed by the path of node ids from the main
 * component down to the overridden node ("" is the instance itself), joined
 * with INSTANCE_PATH_SEPARATOR, then by field name. Design systems (S-01)
 * define which fields can be overridden.
 */
export type InstanceOverrides = Record<string, Record<string, unknown>>

export interface InstanceNode extends BaseNode, SceneFields, GeometryFields, CornerFields, ContainerFields {
  type: 'instance'
  /** The main component. It may live in another file (libraries, S-06). */
  componentId: NodeId
  /** Library file id when the component comes from a library; null for this file. */
  componentFileId: string | null
  overrides: InstanceOverrides
  /** Values of the component's properties, by name; missing ones use the defaults (S-02). */
  componentProperties: Record<string, string | boolean>
}

export type SceneNode =
  | FrameNode
  | GroupNode
  | RectangleNode
  | EllipseNode
  | LineNode
  | PolygonNode
  | StarNode
  | VectorNode
  | TextNode
  | ImageNode
  | ComponentNode
  | ComponentSetNode
  | InstanceNode

export type FidmaNode = PageNode | SceneNode

export type NodeOfType<T extends NodeType> = Extract<FidmaNode, { type: T }>

/**
 * Node types that may have children. An instance has none of its own: its
 * content comes from the main component, changed by its overrides. Readers
 * may derive that content as nodes with ids made by INSTANCE_PATH_SEPARATOR
 * and the instance as parent (S-01); buildTree accepts them.
 */
export const CONTAINER_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  'page',
  'frame',
  'group',
  'component',
  'component-set',
])

export function canHaveChildren(type: NodeType): boolean {
  return CONTAINER_TYPES.has(type)
}

// ---------------------------------------------------------------------------
// File metadata (the `meta` map)
// ---------------------------------------------------------------------------

export interface FileMeta {
  schemaVersion: number
}

// ---------------------------------------------------------------------------
// Defaults and node creation
// ---------------------------------------------------------------------------

export const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 }
export const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 }
/** Default page background, a light grey. */
export const PAGE_BACKGROUND: Color = { r: 0.96, g: 0.96, b: 0.96, a: 1 }
/** Default fill of new shapes, a mid grey. */
export const SHAPE_FILL: Color = { r: 0.85, g: 0.85, b: 0.85, a: 1 }

export function solid(color: Color, opacity = 1): SolidPaint {
  return { type: 'solid', color: { ...color }, opacity, visible: true }
}

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: 'Inter',
  fontWeight: 400,
  italic: false,
  fontSize: 16,
  lineHeight: { unit: 'auto' },
  letterSpacing: { unit: 'percent', value: 0 },
  textCase: 'original',
  textDecoration: 'none',
}

const baseDefaults = { name: '', visible: true, locked: false }

const sceneDefaults: SceneFields = {
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  rotation: 0,
  flipX: false,
  flipY: false,
  opacity: 1,
  blendMode: 'normal',
  isMask: false,
  effects: [],
  exportSettings: [],
  constraints: { horizontal: 'min', vertical: 'min' },
  layoutPositioning: 'auto',
  layoutSizingHorizontal: 'fixed',
  layoutSizingVertical: 'fixed',
  effectStyleId: null,
  boundVariables: {},
  explicitVariableModes: {},
  componentPropertyReferences: null,
  reactions: [],
}

const geometryDefaults: GeometryFields = {
  fills: [],
  strokes: [],
  strokeWeight: 1,
  strokeAlign: 'inside',
  strokeCap: 'none',
  strokeJoin: 'miter',
  strokeDashes: [],
  fillStyleId: null,
  strokeStyleId: null,
}

const cornerDefaults: CornerFields = { cornerRadius: 0, cornerSmoothing: 0 }

const containerDefaults: ContainerFields = {
  clipsContent: true,
  layoutMode: 'none',
  layoutWrap: false,
  itemSpacing: 0,
  counterAxisSpacing: 0,
  paddingTop: 0,
  paddingRight: 0,
  paddingBottom: 0,
  paddingLeft: 0,
  primaryAxisAlignItems: 'min',
  counterAxisAlignItems: 'min',
  layoutGrids: [],
  gridStyleId: null,
}

type Defaults<T extends FidmaNode> = Omit<T, 'id' | 'type' | 'parentId' | 'index'>

/**
 * Default values of every field, per node type. A reader fills in a missing
 * field from here, so a field added later without a schema bump still reads
 * as a complete node.
 */
export const NODE_DEFAULTS: { [T in NodeType]: Defaults<NodeOfType<T>> } = {
  page: { ...baseDefaults, name: 'Page', backgroundColor: PAGE_BACKGROUND, flows: [], prototypeDevice: 'none' },
  frame: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    ...containerDefaults,
    name: 'Frame',
    fills: [solid(WHITE)],
  },
  group: { ...baseDefaults, ...sceneDefaults, name: 'Group' },
  rectangle: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    name: 'Rectangle',
    fills: [solid(SHAPE_FILL)],
  },
  ellipse: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    name: 'Ellipse',
    fills: [solid(SHAPE_FILL)],
    arcStart: 0,
    arcEnd: 2 * Math.PI,
    innerRadius: 0,
  },
  line: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    name: 'Line',
    height: 0,
    strokes: [solid(BLACK)],
    strokeAlign: 'center',
    startCap: 'none',
    endCap: 'none',
  },
  polygon: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    name: 'Polygon',
    fills: [solid(SHAPE_FILL)],
    pointCount: 3,
  },
  star: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    name: 'Star',
    fills: [solid(SHAPE_FILL)],
    pointCount: 5,
    innerRadius: 0.382,
  },
  vector: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    name: 'Vector',
    strokes: [solid(BLACK)],
    strokeAlign: 'center',
    vectorNetwork: { vertices: [], segments: [], regions: [] },
  },
  text: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    name: 'Text',
    fills: [solid(BLACK)],
    characters: '',
    style: DEFAULT_TEXT_STYLE,
    runs: [],
    paragraphs: [],
    textAlign: 'left',
    textVerticalAlign: 'top',
    autoResize: 'width',
    textStyleId: null,
  },
  image: { ...baseDefaults, ...sceneDefaults, ...geometryDefaults, ...cornerDefaults, name: 'Image' },
  component: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    ...containerDefaults,
    name: 'Component',
    fills: [solid(WHITE)],
    description: '',
    componentPropertyDefinitions: {},
    variantProperties: null,
  },
  'component-set': {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    ...containerDefaults,
    name: 'Component set',
    description: '',
    componentPropertyDefinitions: {},
  },
  instance: {
    ...baseDefaults,
    ...sceneDefaults,
    ...geometryDefaults,
    ...cornerDefaults,
    ...containerDefaults,
    name: 'Instance',
    componentId: '',
    componentFileId: null,
    overrides: {},
    componentProperties: {},
  },
}

/** A deep copy through JSON, so defaults are never shared between nodes. */
function cloneValue<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

/** What createNode needs: the identity fields, and any field to set. */
export type NewNode<T extends NodeType> = Pick<NodeOfType<T>, 'id' | 'parentId' | 'index'> &
  Partial<Defaults<NodeOfType<T>>>

/** Builds a complete node of a type from its identity fields and any overrides. */
export function createNode<T extends NodeType>(type: T, init: NewNode<T>): NodeOfType<T> {
  if (!isNodeType(type)) throw new Error(`unknown node type: ${String(type)}`)
  if (type === 'page' ? init.parentId !== null : init.parentId === null) {
    throw new Error(`${type} node ${init.id}: only pages have no parent`)
  }
  const defaults = cloneValue(NODE_DEFAULTS[type])
  return { ...defaults, ...cloneValue(init), type } as unknown as NodeOfType<T>
}

/**
 * Completes a node read from storage: fills in missing fields from the
 * defaults of its type. Returns null when the record has no valid id or type.
 */
export function normalizeNode(record: Record<string, unknown>): FidmaNode | null {
  const { id, type } = record
  if (typeof id !== 'string' || id === '' || !isNodeType(type)) return null
  const parentId = typeof record.parentId === 'string' ? record.parentId : null
  const index = typeof record.index === 'string' ? record.index : ''
  const node = { ...cloneValue(NODE_DEFAULTS[type]), ...record, id, type, parentId, index }
  return node as FidmaNode
}

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** A new random node id: 16 characters from a 62-letter alphabet (~95 bits). */
export function newNodeId(): NodeId {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let id = ''
  for (const byte of bytes) id += ID_ALPHABET[byte % ID_ALPHABET.length]
  return id
}

// ---------------------------------------------------------------------------
// Sibling order: fractional indexes
// ---------------------------------------------------------------------------

/**
 * Orders two siblings: by index, then by id. Two people inserting at the same
 * place at the same time get the same index; the id breaks the tie the same
 * way on every client.
 */
export function compareSiblings(
  a: { id: NodeId; index: FractionalIndex },
  b: { id: NodeId; index: FractionalIndex },
): number {
  if (a.index !== b.index) return a.index < b.index ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

/**
 * An index between two indexes. `before` null means the start, `after` null
 * the end. Throws when `before` does not sort strictly before `after`; use
 * indexAt when siblings may share an index.
 */
export function indexBetween(before: FractionalIndex | null, after: FractionalIndex | null): FractionalIndex {
  if (before !== null && after !== null && before >= after) {
    throw new Error(`indexBetween: ${before} is not before ${after}`)
  }
  return generateKeyBetween(before, after)
}

/** `count` ascending indexes between two indexes, for inserting many at once. */
export function indexesBetween(
  before: FractionalIndex | null,
  after: FractionalIndex | null,
  count: number,
): FractionalIndex[] {
  if (before !== null && after !== null && before >= after) {
    throw new Error(`indexesBetween: ${before} is not before ${after}`)
  }
  return generateNKeysBetween(before, after, count)
}

/**
 * Indexes for inserting `count` nodes at `position` (0 = first) in a list of
 * siblings that is already sorted with compareSiblings. Siblings that share
 * an index (after concurrent inserts) are handled: the new nodes go after
 * all siblings that share the index just before the position.
 */
export function indexesAt(
  sortedSiblingIndexes: readonly FractionalIndex[],
  position: number,
  count = 1,
): FractionalIndex[] {
  const pos = Math.max(0, Math.min(position, sortedSiblingIndexes.length))
  const before = pos > 0 ? sortedSiblingIndexes[pos - 1] : null
  let after: FractionalIndex | null = null
  for (let i = pos; i < sortedSiblingIndexes.length; i++) {
    const candidate = sortedSiblingIndexes[i]
    if (before === null || candidate > before) {
      after = candidate
      break
    }
  }
  return indexesBetween(before, after, count)
}

/** The index for inserting one node at `position`; see indexesAt. */
export function indexAt(sortedSiblingIndexes: readonly FractionalIndex[], position: number): FractionalIndex {
  return indexesAt(sortedSiblingIndexes, position, 1)[0]
}

// ---------------------------------------------------------------------------
// Tree derivation
// ---------------------------------------------------------------------------

/** The fields tree derivation needs from a node. */
export interface TreeEntry {
  id: NodeId
  type: NodeType
  parentId: NodeId | null
  index: FractionalIndex
}

export interface NodeTree {
  /** Page ids in display order. */
  pages: NodeId[]
  /** Children of every page and container, in sibling order. */
  children: Map<NodeId, NodeId[]>
  /**
   * The effective parent of every node in the tree. It differs from the
   * stored parentId only for nodes that were repaired.
   */
  parentOf: Map<NodeId, NodeId>
  /** Nodes whose stored parent was replaced on read (orphans and cycle breaks). */
  repaired: NodeId[]
}

/**
 * Derives the node tree from parentId and index. Every client gets the same
 * tree from the same nodes. Concurrent edits can leave a stored tree that is
 * not valid; it is repaired on read, by these deterministic rules:
 *
 * 1. Pages are the entries of `pageIds` that exist as page nodes, in that
 *    order, without duplicates. Page nodes missing from the list follow, in
 *    id order. With no page at all, there is no tree to attach nodes to and
 *    every scene node is dropped.
 * 2. A scene node whose parent is missing, is itself, or cannot have
 *    children is an orphan. An instance holds only derived nodes (S-01).
 * 3. A cycle is broken at its member with the smallest id, which becomes an
 *    orphan; the other members keep their parents.
 * 4. Orphans are placed on the first page, at their stored index.
 *
 * A repaired node is not written back here; the editor may persist the
 * repair as an ordinary edit (D-02).
 */
export function buildTree(entries: Iterable<TreeEntry>, pageIds: readonly NodeId[]): NodeTree {
  const byId = new Map<NodeId, TreeEntry>()
  for (const entry of entries) byId.set(entry.id, entry)

  const pages: NodeId[] = []
  const seen = new Set<NodeId>()
  for (const id of pageIds) {
    if (!seen.has(id) && byId.get(id)?.type === 'page') {
      pages.push(id)
      seen.add(id)
    }
  }
  const unlisted = [...byId.values()]
    .filter((e) => e.type === 'page' && !seen.has(e.id))
    .map((e) => e.id)
    .sort()
  pages.push(...unlisted)
  const pageSet = new Set(pages)

  const children = new Map<NodeId, NodeId[]>()
  const parentOf = new Map<NodeId, NodeId>()
  const repaired: NodeId[] = []
  for (const id of pages) children.set(id, [])
  if (pages.length === 0) return { pages, children, parentOf, repaired }
  const firstPage = pages[0]

  // Rule 2: the stored parent, when it is a valid place for a child.
  const storedParent = (entry: TreeEntry): NodeId | null => {
    const parentId = entry.parentId
    if (parentId === null || parentId === entry.id) return null
    const parent = byId.get(parentId)
    if (!parent || !(canHaveChildren(parent.type) || (parent.type === 'instance' && isDerivedId(entry.id)))) return null
    return parentId
  }

  // Resolve each scene node's effective parent. `state` marks nodes as being
  // walked (1) or done (2), to find cycles in one pass.
  const state = new Map<NodeId, 1 | 2>()
  const ids = [...byId.keys()].filter((id) => byId.get(id)!.type !== 'page').sort()
  for (const start of ids) {
    if (state.has(start)) continue
    const path: NodeId[] = []
    let current: NodeId | null = start
    while (current !== null && !pageSet.has(current) && !state.has(current)) {
      state.set(current, 1)
      path.push(current)
      current = storedParent(byId.get(current)!)
    }
    if (current !== null && state.get(current) === 1) {
      // Rule 3: the path from `current` on is a cycle.
      const cycle = path.slice(path.indexOf(current))
      const breakAt = [...cycle].sort()[0]
      parentOf.set(breakAt, firstPage)
      repaired.push(breakAt)
    }
    for (const id of path) {
      if (!parentOf.has(id)) {
        const parent = storedParent(byId.get(id)!)
        if (parent === null) repaired.push(id) // Rule 4: orphan.
        parentOf.set(id, parent ?? firstPage)
      }
      state.set(id, 2)
    }
  }

  for (const [id, parent] of parentOf) {
    let list = children.get(parent)
    if (!list) {
      list = []
      children.set(parent, list)
    }
    list.push(id)
  }
  for (const list of children.values()) {
    list.sort((a, b) => compareSiblings(byId.get(a)!, byId.get(b)!))
  }
  repaired.sort()
  return { pages, children, parentOf, repaired }
}
