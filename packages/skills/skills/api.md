# execute snippet API

Full reference of the global functions in the `execute` snippet (synchronous QuickJS sandbox). Generated from the Lakar source; every example runs on its own on an empty document. Read it only when the `execute` tool description and the `core` skill are not enough.

## Functions

### add

`add(parentId: string | null, node: {type: 'board'|'frame'|'text'|'rect'|'ellipse'|'path'|'icon'|'instance', name, ...}): string`

Add a node to board/frame parentId (null = active page of the session — default first page: a board, or a free node on the canvas outside boards with x/y page coordinates, without fill sizes/constraints). Closed catalog: board, frame, text, rect, ellipse, path, icon, instance (Components section). parentId '<instanceId>/<frameSlotId>' fills an instance slot. Children are added one by one (no nested children). Returns the 8 character ID synchronously. Icon: {type:'icon', lib:'lucide'|'simple-icons'|'custom' (document icons from add_icons), icon:<canonical name>, size, color?, strokeWidth?, filled?}; aliases are converted to canonical names (lucide 'home' → 'house'), name defaults to 'Icon / <lib> / <icon>', version is filled automatically (do not send it); unknown name → ICON_UNKNOWN + 3 suggestions (search with iconSearch).

- Returns: new node ID (8 character string)
- Errors: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Title', content:'Hello', size:32});
add(b, {type:'icon', lib:'lucide', icon:'home', size:24, color:'#1A1A1A'});
```

### update

`update(id: string, patch: {...}): void`

Shallow merge of properties into a node; null removes an optional property. type/id/children cannot be changed (changing type → replace). id '<instanceId>/<masterNodeId>' (instance content) or node properties on an instance (e.g. fills) become overrides of that instance; the master stays. id '<breakpointBoardId>/<baseLayerId>' becomes a breakpoint override of that board; base and wider breakpoints stay. Extra properties per type: a child with position:'absolute' may carry constraints:{h,v} (start|end|center|stretch|scale — behaviour when the parent is resized through update); text may carry decoration:'underline'|'strikethrough'|'none' and runs:[{start,length,style}] — per character range styles (style subset: family/weight/style/size/lineHeight/letterSpacing/color/decoration, ranges ordered within content). Patching content without runs resets old ranges. A master may carry variantOf:{set, props:{axis→value}} (axis = master enum prop) and an instance variant:{axis→value} to pick another variant in the set of its componentId.

- Returns: undefined
- Errors: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const t = add(b, {type:'text', name:'Title', content:'Hello', size:32});
update(t, {size: 40, color: '#1A1A1A'});
```

### replace

`replace(id: string, node: {type, name, ...}): void`

Replace all node properties (the type may change, except board ↔ non board). ID and position stay; children are kept when the new type is frame/board.

- Returns: undefined
- Errors: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const r = add(b, {type:'rect', name:'Box', width:100, height:40});
replace(r, {type:'ellipse', name:'Circle', width:40, height:40});
```

### move

`move(id: string, parentId: string | null, index?: number): void`

Move a node to board/frame parentId at index (default end). parentId null only for boards: changes board order on the page. parentId '<instanceId>/<frameSlotId>' = into an instance slot.

- Returns: undefined
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const f = add(b, {type:'frame', name:'Card', layout:'column'});
const t = add(b, {type:'text', name:'Title', content:'Hello', size:16});
move(t, f, 0);
```

### duplicate

`duplicate(id: string, patch?: {...}): string`

Copy a node with its subtree with new IDs, inserted right after the source; patch (update rules) is merged into the copy root.

- Returns: ID of the copy root (8-character string)
- Errors: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const f = add(b, {type:'frame', name:'Card', layout:'column', gap:8});
add(f, {type:'text', name:'Title', content:'Hello', size:16});
duplicate(f, {name:'Card 2'});
```

### remove

`remove(id: string): void`

Remove a node with its subtree; the ID cannot be reused. A removed component master detaches all its instances (ordinary nodes with new IDs) in the same commit.

- Returns: undefined
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const t = add(b, {type:'text', name:'Temporary', content:'x', size:12});
remove(t);
```

### setComponent

`setComponent(id: string, component?: {props: [{name, type:'text'|'boolean'|'enum', default, options?, binds:[{nodeId, prop}]}], slots: [{name, nodeId}]} | null): void`

Make a child node (frame/text/rect/ellipse/path/icon) a component master; without component = {props:[], slots:[]} (an existing master does not change). props: name [a-z][A-Za-z0-9]*, binds writes the prop value into node properties inside the master (boolean prop + prop:'visible' hides the node). slots: a descendant frame of the master whose content is replaced per instance. null drops master status: all its instances are detached in the same commit. Insert an instance with add(parentId, {type:'instance', name, componentId: id, props?}). Variant set: update(master, {variantOf:{set, props:{axis→value}}}) marks the master as a variant (axis = its enum prop; one set needs the same axes + unique combinations); an instance picks through the variant field in add or update(inst, {variant:{axis→value}}); overrides follow by name-path when switching within one set.

- Returns: undefined
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16});
const t = add(k, {type:'text', name:'Title', content:'Title', size:16});
setComponent(k, {props:[{name:'title', type:'text', default:'Title', binds:[{nodeId:t, prop:'content'}]}], slots:[]});
add(b, {type:'instance', name:'Promo card', componentId:k, props:{title:'Promo'}});
```

### resetOverride

`resetOverride(address: string, props?: string[], scope?: 'self'|'subtree'|'owner'): void`

Remove instance content/breakpoint overrides: address = '<instanceId>/<masterNodeId>' (or the instance ID for root overrides) or '<breakpointBoardId>/<baseLayerId>'; props = only those properties, without props = all. scope 'self' (default) only the addressed entry; 'subtree' that entry + its descendants in the master (not a string prefix); 'owner' all overrides of that instance, orphan keys included. The properties follow the master/base+wider cascade again. Orphan overrides (LC-32) can also be cleaned with scope owner or their exact address.

- Returns: undefined
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Card', layout:'column'});
const t = add(k, {type:'text', name:'Title', content:'Title', size:16});
setComponent(k);
const i = add(b, {type:'instance', name:'Card A', componentId:k});
update(i + '/' + t, {content:'Promo', color:'#B42318'});
resetOverride(i + '/' + t, ['color']);
```

### detach

`detach(id: string): string | null`

Replace an instance with ordinary nodes with new IDs in the same place: props, overrides, and slot content applied (same look, nested instances become ordinary nodes too; slot content keeps its IDs). Token refs stay refs. null when the instance root is hidden by its own boolean prop (the instance is removed).

- Returns: new root node ID (8 character string) or null
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Card', layout:'column'});
add(k, {type:'text', name:'Title', content:'Title', size:16});
setComponent(k);
const i = add(b, {type:'instance', name:'Card A', componentId:k});
const f = detach(i);
get(f).type;
```

### arrange

`arrange(ids: string[], opts: {mode:'align', align:'left'|'hcenter'|'right'|'top'|'vcenter'|'bottom'} | {mode:'spread', axis:'x'|'y', gap?: number} | {mode:'grid', cols: number, gap?: number}): {moved: number}`

Line up node positions in absolute document coordinates (x/y of each node is computed from the parent chain; nodes in different parents still line up). mode 'align' + align 'left'|'hcenter'|'right' (or 'top'|'vcenter'|'bottom') matches the edge/center of the group box. mode 'spread' + axis 'x'|'y' spaces evenly: numeric gap = fixed distance from the left/top edge of the group, without gap = the remaining space divided evenly (node order follows current positions). mode 'grid' + cols rearranges into rows×columns from the top left corner of the group (reading order y then x; default gap 24; column width = widest node in that column, row height = tallest node in that row). Requirement: every node has numeric x/y — a board or a child with position:'absolute'. Auto layout children have no x/y → SCHEMA_INVALID (set it through update first, or tidy up through the parent's gap/order). Non numeric width/height (hug/fill) counts as 0. Result: {moved} = number of nodes whose position changed.

- Returns: {moved: number}
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const a = add(null, {type:'board', name:'Card', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:600, y:300, width:390, height:844, screen:'mobile'});
const d = add(null, {type:'board', name:'Profile', x:1200, y:900, width:390, height:844, screen:'mobile'});
arrange([a, c, d], {mode:'spread', axis:'x', gap:80});
```

### setTokens

`setTokens(map: {[name: string]: string | number | {type, value, modes?} | null}): void`

Merge tokens into the document (name segments [a-z0-9-] separated by dots, e.g. 'colors.primary'); null removes. Reference with {$token:'colors.primary'}. Flat value: existing token → replace value (type/modes stay); new token → type inferred from the slots that reference it. Typed: {type:'color'|'radius'|'spacing'|'container'|'breakpoint'|'fontFamily'|'fontWeight'|'fontSize'|'lineHeight'|'letterSpacing', value, modes?:{dark:...}}.

- Returns: undefined
- Errors: SCHEMA_INVALID, TOKEN_UNKNOWN

```js
setTokens({'colors.primary': '#0F62FE', 'spacing.4': 16});
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Accent', width:40, height:40, fills:[{type:'solid', color:{$token:'colors.primary'}}]});
```

### setTokenModes

`setTokenModes(modes: string[] | null): void`

Replace the list of document theme modes: at least one, no duplicates, first element = default; names start with a lowercase letter/digit then [a-z0-9-], at most 32 characters. null removes. token.modes keys and board themeMode must be in this list (checked at commit).

- Returns: undefined
- Errors: SCHEMA_INVALID

```js
setTokenModes(['light', 'dark']);
setTokens({'colors.bg': {type:'color', value:'#FFFFFF', modes:{dark:'#0B0C0F'}}});
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
update(b, {themeMode:'dark', fills:[{type:'solid', color:{$token:'colors.bg'}}]});
```

### setFlows

`setFlows(flows: {id, name, startBoardId}[] | null): void`

Replace the whole list of prototype flows (entry points of Present mode; full list, not a per flow patch): {id: unique 8 character ID, name, startBoardId: ID of an existing board — a board created by an earlier op in the same snippet works}. null removes flows. Interactions between boards are set through the `interactions` property on nodes/boards (see update).

- Returns: undefined
- Errors: SCHEMA_INVALID

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
const card = add(b, {type:'frame', name:'Card', width:342, height:64});
add(card, {type:'rect', name:'Button', width:120, height:40, interactions:[{id:'Intr0001', trigger:'tap', action:{kind:'navigate', boardId:c}, transition:{kind:'slide', direction:'left'}}]});
setFlows([{id:'Flow0001', name:'Main flow', startBoardId:b}]);
```

### setInteractions

`setInteractions(id, interactions: Interaction[] | null): void`

Replace the prototype interactions list on one node/board. Canonical triggers click/hover/press/afterDelay/key; tap/drag are compatibility aliases. smartAnimate matches layers across boards by name-path, so give layers that must morph consistent names. action: {kind:'navigate', boardId} | {kind:'back'} | {kind:'openLink', url}, or on the board itself {kind:'setSwitch', switchId, to: state name} | {kind:'setSwitch', switchId, step:'next'|'previous'} | {kind:'scrollTo', nodeId}. Switches are set with update(board, {switches:[{id, name, states, initial?, loop?, autoMs?}]}) and a layer's look per state with update(id, {stateStyles:[{switch, states, props?, hidden?:true, durationMs?, delayMs?, easing?}]}): skill states.

- Returns: undefined
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
const card = add(b, {type:'frame', name:'Card', width:342, height:64});
add(card, {type:'text', name:'Label', content:'Detail', size:16, lineHeight:24});
setInteractions(card, [{id:'Intr0001', trigger:'click', action:{kind:'navigate', boardId:c}, transition:{kind:'smartAnimate', durationMs:300, easing:'easeInOut'}}]);
```

### getInteractions

`getInteractions(id?): {owners} | {id, interactions}`

Read prototype interactions. Without id: all interaction owners in the document. With id: the interactions of that node/board (empty array when none).

- Returns: {owners: [{id,name,type,interactions}]} | {id, interactions}
- Errors: NOT_FOUND, EXEC_ERROR

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
update(b, {interactions:[{id:'Intr0001', trigger:'afterDelay', delayMs:800, action:{kind:'navigate', boardId:c}, transition:{kind:'dissolve'}}]});
getInteractions(b);
```

### listFlows

`listFlows(): PrototypeFlowAnalysis`

Analyze the prototype graph between boards: starting points, reachable/unreachable, dead ends, SCC cycles, navigate edges whose target is missing (dangling), and in-board actions whose switch, state or layer is not on the board (missingTargets).

- Returns: {boards, edges, startingPoints, reachable, unreachable, deadEnds, cycles, flows, dangling, missingTargets}
- Errors: EXEC_ERROR

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
update(b, {interactions:[{id:'Intr0001', trigger:'click', action:{kind:'navigate', boardId:c}}]});
listFlows();
```

### renameToken

`renameToken(from: string, to: string): void`

Rename a token: the definition moves (order kept) and every {$token: from} ref in the document changes in the same commit. Missing from → TOKEN_UNKNOWN; to already used → CONFLICT.

- Returns: undefined
- Errors: SCHEMA_INVALID, TOKEN_UNKNOWN, CONFLICT

```js
setTokens({'colors.primary': '#0F62FE'});
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Accent', width:40, height:40, fills:[{type:'solid', color:{$token:'colors.primary'}}]});
renameToken('colors.primary', 'colors.brand');
```

### getKeyframes

`getKeyframes(): {[name: string]: KeyframesDef}`

Read the v17 custom animation keyframes table as it is. Built-in presets are not listed; use presetId on a node animations property.

- Returns: {[name: string]: KeyframesDef}
- Errors: EXEC_ERROR

```js
setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}},{offset:1,props:{opacity:1}}]}});
getKeyframes();
```

### setKeyframes

`setKeyframes(map: {[name: string]: KeyframesDef | null}): void`

Add, replace, or delete (null) named keyframes: {steps:[{offset:0–1, props, easing?}]}, offsets rising; the whole map is checked first, and a name still in use cannot be deleted (CONFLICT). A step's easing runs from that step to the next; without it the animation's own easing applies. props: opacity, translate [x,y] px, rotate (degrees or {x,y,z,angle}), scale (number or [x,y]), skew [x,y] degrees, matrix (6 or 16 numbers, after the layer's own transform); blur px, brightness, contrast, saturate (1 = unchanged), grayscale (0 = unchanged), hueRotate degrees, all on top of the layer's static filters; fill, color (text and icons), strokeColor as #RRGGBB or #RRGGBBAA; shadows (the full list, [] = none), radius (number or 4 corners), width, height px, clip [top,right,bottom,left]; letterSpacing (fraction of the font size), trim [start,end] 0–1 (a line that draws itself; needs a stroke), fillPosition [x,y] (top fill layer). Lengths in clip and fillPosition are px or {pct: fraction}. fill needs a solid bottom fill (or none). Put keyframes on a layer with update(id, {animations:[{keyframesRef:name, durationMs?, easing?, trigger?, …}]}), at most 16 per layer. Triggers: load, inView, prototype, hover (revert:true returns smoothly and ends on the last step; hoverUp:n starts from the n-th ancestor), scroll (scroll:{source:'view'|'page', range, smoothMs?}; view range is a fraction of the layer's way across the screen, page range is px) and pointer (pointer:{axis:'x'|'y', area?:'self'|'board', smoothMs?}; 0.5 = cursor in the middle or away). Scroll and pointer ignore duration, delay, and iterations. composition:'add' sums with the other animations of the same property (cursor x + y); origin [x,y] is the pivot. Still images show scroll motion at its end and pointer motion at 0.5.

- Returns: undefined
- Errors: SCHEMA_INVALID, CONFLICT

```js
setKeyframes({rise:{steps:[{offset:0,props:{opacity:0,translate:[0,24]}},{offset:1,props:{opacity:1,translate:[0,0]}}]}});
setKeyframes({lift:{steps:[{offset:0,props:{translate:[0,0]}},{offset:1,props:{translate:[0,-8],shadows:[{x:0,y:12,blur:24,color:'#00000026'}]}}]}});
```

### renameKeyframe

`renameKeyframe(from: string, to: string): void`

Rename a keyframes definition and update all references on nodes, slots, and instance overrides in one transaction.

- Returns: undefined
- Errors: SCHEMA_INVALID, KEYFRAME_UNKNOWN, CONFLICT

```js
setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}},{offset:1,props:{opacity:1}}]}});
renameKeyframe('rise', 'enter');
```

### getFonts

`getFonts(): {[family: string]: {license: 'open'|'check', source?, faces: [{assetId, format, weight, style, unicodeRange?}]}}`

Fonts that belong to this file, e.g. the ones import_url brought along. Use the name as `family` on a text; it wins over an installed font with the same name. `weight` [min, max] = variable font: any whole number in that range works (e.g. 510). `license:'check'` = the font came from a website, so tell the user to make sure they may use it.

- Returns: {[family]: {license, source?, faces}} ({} when the file has no fonts of its own)
- Errors: EXEC_ERROR

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const [family] = Object.keys(getFonts());
add(b, {type:'text', name:'Title', content:'Hello', size:24, lineHeight:32, ...(family && {family})});
```

### setFonts

`setFonts(map: {[family: string]: {license, source?, faces} | null}): void`

Adds or replaces fonts of this file; null removes one (its texts use an installed font with that name, if there is one). `faces[]`: `{assetId, format:'woff2'|'woff'|'truetype'|'opentype', weight: number|[min,max], style:'normal'|'italic', unicodeRange?}`; assetId = a font file that is already in Lakar (from getFonts). One wrong entry rejects the whole call.

- Returns: undefined
- Errors: SCHEMA_INVALID

```js
setFonts({'Site Sans': {license:'check', source:'example.com', faces:[{assetId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', format:'woff2', weight:[200, 800], style:'normal'}]}});
setFonts({'Site Sans': null});
```

### importCssVariables

`importCssVariables(css: string): {tokens: {variable, token, type, status}[], modes: string[], skipped: {source, reason, detail}[]}`

Create typed tokens from the content of a CSS variables file. :root/html blocks = default values, [data-theme="x"] = mode x (registered in tokenModes; a document without modes: :root becomes the light mode). Names: a document token with the same cssVar is reused (status update, refs stay; mode values not named by the CSS are kept), otherwise '-' → '.' (--colors-bg → colors.bg). Type from value and name (color → color; radius, space/gap, text/font-size, font-weight, leading, tracking, font family); rem = 16px. Unmapped variables (shadows, other units, other selectors) are skipped and reported in skipped; no token at all → SCHEMA_INVALID.

- Returns: {tokens: [{variable, token, type, status}], modes, skipped: [{source, reason, detail}]}
- Errors: SCHEMA_INVALID, EXEC_ERROR

```js
importCssVariables(':root { --colors-bg: #ffffff; --radius-md: 12px; } [data-theme="dark"] { --colors-bg: #0f0f0f; }');
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
update(b, {themeMode:'dark'});
add(b, {type:'rect', name:'Card', width:120, height:80, radius:{$token:'radius.md'}, fills:[{type:'solid', color:{$token:'colors.bg'}}]});
```

### importDtcgTokens

`importDtcgTokens(json: string): {tokens: {path, token, type, status, alias?}[], modes: string[], skipped: {source, reason, detail}[]}`

Create typed tokens from the content of a W3C DTCG JSON file (one commit: setTokenModes then setTokens). Nested groups become token names joined with "."; $extensions.mode = values per theme mode (registered in tokenModes). Type: $extensions["com.lakar"].type (written by Lakar export) > $type (color/fontFamily/fontWeight 1:1; dimension px → by name when it matches otherwise spacing, em → letterSpacing; number → fontWeight only when the name contains "weight") > name segments (radius, breakpoint, container, size, leading). Alias "{a.b}" is resolved to the target token value in the same file (alias column of the result); fontFamily arrays joined with ", "; weight keywords (thin…black, normal, bold) become numbers; rem = 16px. Unsupported entries (typography, shadow, border, gradient, transition, invalid mode/token name, unknown alias, invalid value) are skipped and reported in skipped; no token at all → SCHEMA_INVALID.

- Returns: {tokens: [{path, token, type, status, alias?}], modes, skipped: [{source, reason, detail}]}
- Errors: SCHEMA_INVALID, EXEC_ERROR

```js
importDtcgTokens(JSON.stringify({colors:{bg:{$type:"color",$value:"#FFFFFF",$extensions:{mode:{dark:"#0B0C0F"}}}},"radius-md":{$type:"dimension",$value:{value:12,unit:"px"},$extensions:{"com.lakar":{type:"radius"}}}}));
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
update(b, {themeMode:'dark'});
add(b, {type:'rect', name:'Card', width:120, height:80, radius:{$token:'radius-md'}, fills:[{type:'solid', color:{$token:'colors.bg'}}]});
```

### get

`get(id: string): NodeView`

Read one node as a flat copy: stored properties (tokens as they are) + parentId, path (names board→node), childIds (board/frame), measuredHeight (height:"hug" board, last render before the snippet). Sees the changes of this snippet. An instance is read as stored (componentId, props, overrides, slots; no childIds, slot content through children(instanceId)); its content through the address '<instanceId>/<masterNodeId>' = effective node. Breakpoint layers are read through '<breakpointBoardId>/<baseLayerId>' (cascade overrides applied; id/parentId/childIds have composite addresses).

- Returns: NodeView
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const t = add(b, {type:'text', name:'Title', content:'Hello', size:32});
get(t).path;
```

### find

`find(query?: {type?, name?: string | RegExp, within?: string}): NodeView[]`

Find stored nodes in document order (instance slot content included, parentId = instance; master content inside an instance is not). String name = exact, RegExp = match; within = only descendants of that board/frame/instance.

- Returns: NodeView[] (document order)
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Title', content:'Hello', size:32});
find({type:'text', name:/^Tit/, within: b}).map((n) => n.id);
```

### children

`children(id: string | null): NodeView[]`

Direct children of a node in document order; null = boards on the active page of the session. Instance → its stored slot content (not the master content; that is through get with a composite address). Leaf node → [].

- Returns: NodeView[]
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Title', content:'Hello', size:32});
children(b).map((n) => n.name);
```

### getTokens

`getTokens(): {tokens: {[name: string]: {type, value, modes?}}, modes: string[]}`

Read document tokens in their stored shape (type, value, modes per theme mode) and the list of theme modes (tokenModes; first element = default, [] without modes). Sees the changes of this snippet. Effective mode value of a board = modes[board.themeMode ?? modes[0]] ?? value.

- Returns: {tokens: {[name]: {type, value, modes?}}, modes: string[]}
- Errors: SCHEMA_INVALID

```js
setTokenModes(['light', 'dark']);
setTokens({'colors.bg': {type:'color', value:'#FFFFFF', modes:{dark:'#0B0C0F'}}, 'spacing.4': 16});
const { tokens, modes } = getTokens();
[modes, tokens['colors.bg'].modes.dark];
```

### analyze

`analyze(opts?: {scope?: string, limit?: number, minCluster?: number}): {nodes, colors: {value,count}[], literalColors, tokenColors, typography: {family,weight,size,count}[], spacing: {gaps:{value,count}[], paddings:{value,count}[]}, clusters: {shape,count,ids}[]}`

Audit design consistency before reporting done — tidy output uses few distinct values and tokenized colors. scope = node ID: only its subtree (itself included); without an argument = the whole document. limit = max entries per category (default 10). minCluster = minimum repetitions of a reported structure (default 3). Colors are collected from fills (solid + gradient stops), strokes, shadows, and text/icon color; hex literals are reported as they are, {$token} refs as "$token <name>" (compare literalColors vs tokenColors). Typography from text nodes (family/weight/size; default = "(default)"/400). Spacing from gap/columnGap/rowGap and container padding components (token refs reported as "$token <name>"). clusters = same typed subtrees (node type + child types, recursive, properties ignored) appearing ≥ minCluster times — setComponent candidates.

- Returns: {nodes, colors, literalColors, tokenColors, typography, spacing:{gaps,paddings}, clusters}
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Title', content:'Hello', size:32, color:'#1A1A1A'});
add(b, {type:'text', name:'Body', content:'Text', size:16, lineHeight:24, color:'#1A1A1A'});
analyze({scope: b}).colors;
```

### diff

`diff(opts?: {scope?: string, limit?: number}): {added: {id,type,name,path}[], removed: {id,type,name,path}[], changed: {id,type,name,path,props:{[key]:{from?,to?}}}[], moved: {id,type,name,path,from:{parentId,index},to:{parentId,index}}[], docChanged: string[], summary: {added,removed,changed,moved}}`

Structural changes of the document since this snippet started — baseline = the initial document of this execute (not the last commit), so diff() at the end of a snippet answers "what changed because of this code". added/removed = nodes that appeared/disappeared (id + path); changed = same id with different properties (per key: {from,to}; missing on one side = new/removed key); moved = same id with a different parent or sibling order (from/to {parentId,index}); docChanged = changed root keys (tokens, tokenModes, flows, …). Structure properties (children, slots) are not diffed as properties — their membership shows in added/removed/moved. scope = node ID: only its subtree in both versions; limit (default 50) cuts each list, summary holds the real totals.

- Returns: {added, removed, changed, moved, docChanged, summary}
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Card', width:100, height:80, fills:[{type:'solid', color:'#1A1A1A'}]});
update(b, {name:'Home 2'});
diff();
```

### place

`place(w: number, h: number | 'hug', opts?: {near?: string, gap?: number}): {x, y}`

A position {x, y} for a new w×h board that does not overlap boards on the active page of the session (including ones created in this snippet), with gap distance (default 80). h 'hug' = a height:'hug' board (only its top edge counts); existing hug boards use the measured height of the last render. Empty page → {x:0, y:0}; without near → top row, left to right; near → right of that board, then below it.

- Returns: {x: number, y: number}
- Errors: SCHEMA_INVALID, NOT_FOUND

```js
const p = place(1440, 'hug');
add(null, {type:'board', name:'Home', x:p.x, y:p.y, width:1440, height:'hug', screen:'landing'});
```

### iconSearch

`iconSearch(query: string, opts?: {lib?: 'lucide'|'simple-icons'|'custom', limit?: number}): {lib, icon, tags?, title?, aliasOf?}[]`

Search this document's own icons (custom, always first) and the installed catalog: lucide (UI icons) and simple-icons (brand logos only). Ordered by relevance: exact name > name/alias prefix > name token > exact tag > partial tag; default 10 results, max 50. Use the resulting lib + icon in an icon node (aliases are accepted too and stored as the canonical name).

- Returns: {lib, icon, tags?, title?, aliasOf?}[] (may be empty)
- Errors: SCHEMA_INVALID

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const [m] = iconSearch('dumbbell', {lib:'lucide', limit:3});
add(b, {type:'icon', lib:m.lib, icon:m.icon, size:24});
```

### photo

`photo(ref: string): {assetId, width, height, credit, license, creator, sourcePageUrl}`

Stock photo for a ref from the photo_search tool (e.g. 'unsplash:Kq3wLm8xT0a', 'wikimedia:<id>' or 'openverse:<uuid>'). Write the ref as a string literal in the code (photo('unsplash:Kq3wLm8xT0a')), not a variable: the daemon imports it once before the snippet runs (Unsplash: a remote asset served by the daemon; others: a local file). Use assetId in a fill {type:'image', assetId, fit:'cover'} on a frame/rect named 'Image / …'; width/height = original pixel size; credit = ready to use credit line. Attribution is already recorded in the asset metadata: do not show credits in the UI unless the user asks; mention it in the final summary.

- Returns: {assetId, width, height, credit, license, creator, sourcePageUrl}
- Errors: NOT_FOUND, SCHEMA_INVALID

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const p = photo('unsplash:Kq3wLm8xT0a');
const k = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16, width:'fill'});
add(k, {type:'rect', name:'Image / Room', width:'fill', height:200, radius:12, fills:[{type:'image', assetId:p.assetId, fit:'cover'}]});
add(k, {type:'text', name:'Title', content:'Deluxe room, 2 guests', size:16, lineHeight:24, weight:600, color:'#101828'});
```

## Other globals

- `keep: Record<string, any>`: Per session JSON object that persists between executes (e.g. keep.hero = add(...); then get(keep.hero) in the next call). Saved only when execute succeeds; max 64 KB.
- `console.log(...args): void`: Write to data.logs (strings as they are, other values as JSON); max 100 lines / 16 KB.

## Node catalog v1

- Closed: board, frame, text, rect, ellipse, path, icon, instance (Components section). Keys outside the schema → SCHEMA_INVALID. Every child node needs a `name`.
- board (parent null): `{type:'board', name, x, y, width, height, screen:'landing'|'app'|'mobile', expectedSize?:{width,height}, fills?, themeMode?:string}` (themeMode must be in tokenModes). Always clips; children are stacked in a column from the top left (like a frame `layout:'column'`, align start).
- frame: `layout?:'none'|'row'|'column'|'grid'` (default `'none'` = all children absolute at x/y, default 0,0; grid: Grid section), `gap?` (may be negative), `padding?`, `align?:'start'|'center'|'end'|'stretch'` (cross axis), `justify?:'start'|'center'|'end'|'space-between'` (main axis), `wrap?:boolean` (v9, row/column only: `true` = children wrap to the next row/column; distance between lines = `rowGap` in row, `columnGap` in column), `clip?`, `scrollY?` (shift content up), `tag?` (HTML element for code export: header|nav|main|section|article|aside|footer|figure|figcaption|blockquote|ul|ol|li|h1–h6|p|button|a), sizing, paint, radius, effects.
- text: `content, size, family?` (default Inter), `weight?` (100–900, default 400), `style?:'normal'|'italic'`, `lineHeight?` (px), `letterSpacing?` (em), `align?:'left'|'center'|'right'|'justify'`, `wrap?`, `numeric?:'proportional'|'tabular'`, `color?` (default #000000), `tag?` (like frame), sizing, effects.
- rect: sizing, paint, radius, effects. ellipse: sizing, paint, effects + `startDeg?` (0 = 12 o'clock, clockwise), `sweepDeg?` (-360..360), `inner?` (hole ratio [0,1)) for arcs/rings.
- path: `d` (SVG path), `viewBox:[x,y,w,h]`, sizing, paint, effects; optional vector `fillRule?:'nonzero'|'evenodd'`, `strokeLinecap?:'butt'|'round'|'square'`, `strokeLinejoin?:'miter'|'round'|'bevel'`, `strokeDasharray?` (render box px like stroke.width, not viewBox units: multiply by the scale when copying from SVG), `strokeMiterlimit?` (1..100), `svg?` (string values, e.g. {'stroke-opacity':'0.5'}; allowlist: fill-opacity, paint-order, shape-rendering, stroke-dashoffset (px), stroke-opacity). icon: `lib, icon, size, color?, strokeWidth?, filled?`, effects (see add).

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const f = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16, width:'fill', radius:12, fills:[{type:'solid', color:'#F6F7F9'}]});
add(f, {type:'text', name:'Title', content:'Summary', size:20, lineHeight:28, weight:600, color:'#101828'});
add(f, {type:'ellipse', name:'Ring', width:64, height:64, inner:0.8, startDeg:0, sweepDeg:216, fills:[{type:'solid', color:'#4F46E5'}]});
add(f, {type:'path', name:'Shape / Wave', d:'M0 8 Q 12 0 24 8 T 48 8', viewBox:[0,0,48,16], stroke:{color:'#0F766E', width:2, align:'center'}});
```

## Sizing

- `width`/`height`: number (fixed) | `'hug'` (follows content) | `'fill'` (fills the rest of the parent main axis, stretches on the cross axis) + `minWidth`/`maxWidth`/`minHeight`/`maxHeight`.
- Without width/height: follows content on the main axis; on the cross axis follows the parent `align` (board: start = follows content). `'fill'` needs a parent with a known size.
- Text: `wrap` defaults to `'auto'` (one line, no wrapping) when width is empty/'hug', `'wrap'` when width is a number/'fill' (height follows content). `'fixed'` = a width×height box as is. Paragraphs: give a numeric width or 'fill'.
- icon: a `size`×`size` box. A path without width/height (or hug) uses the viewBox size.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const row = add(b, {type:'frame', name:'Row', layout:'row', gap:12, width:'fill', padding:[0,20], align:'center'});
add(row, {type:'text', name:'Paragraph', content:'Long text that wraps to the width left in this row.', size:16, lineHeight:24, width:'fill'});
add(row, {type:'rect', name:'Marker', width:24, height:24, radius:6, fills:[{type:'solid', color:'#2563EB'}]});
```

## Padding and position

- `padding`: number | `[vertical, horizontal]` | `[top, right, bottom, left]` (CSS order).
- `position:'absolute'` + `x`/`y`: relative to the parent box, out of flow (x/y without position in a flow parent → SCHEMA_INVALID). Children of a `layout:'none'` frame are always absolute: x/y accepted, `position:'absolute'` added automatically (stays absolute if the frame layout changes). Use it for `Overlay /` nodes; flex otherwise.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const bar = add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:20, y:746, width:350, height:64, layout:'row', padding:[0,8], align:'center', radius:24, fills:[{type:'solid', color:'#FFFFFF'}], stroke:{color:'#E4E7EC', width:1, align:'inside'}});
add(bar, {type:'icon', lib:'lucide', icon:'house', size:24, color:'#2563EB'});
```

## Grid

- Frame `layout:'grid'` + `gridTemplateColumns?`/`gridTemplateRows?`: array of 1-24 tracks; track = number (px) | `{fr:1}` | `'auto'` | `{minmax:[min, max]}` (min px|'auto', max px|fr|'auto'). No CSS strings and no repeat(): write every track. Without a template = one column.
- `columnGap?`/`rowGap?` (≥ 0, tokens allowed) override `gap` per axis; negative `gap` is ignored in grid. `align` = item position in the cell (vertical axis), `justify` = track distribution.
- Children: `gridColumn?`/`gridRow?` `{start?, end?, span?}` (lines start at 1, negative from the end; end and span not together), e.g. `{span:2}`. A child without width stretches to the cell width; without height it stretches to the cell height only when `align` is empty/'stretch' (otherwise it follows content: give a height). `'fill'` = stretch, `'hug'` = follows content.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const g = add(b, {type:'frame', name:'Card grid', layout:'grid', gridTemplateColumns:[{fr:1}, {fr:1}], columnGap:12, rowGap:12, padding:16, width:'fill'});
for (const n of ['One', 'Two']) add(g, {type:'rect', name:'Card ' + n, height:80, radius:12, fills:[{type:'solid', color:'#F2F4F7'}]});
add(g, {type:'rect', name:'Wide card', height:80, radius:12, gridColumn:{span:2}, fills:[{type:'solid', color:'#E0E7FF'}]});
```

## Paint, stroke, radius

- `fills[]` (frame/rect/ellipse/path/board): `fills[0]` is the bottom layer. `{type:'solid', color}` | `{type:'linear', angle, stops:[{offset, color}]}` (CSS style angle: 0 = up, 90 = right, clockwise) | `{type:'radial', center?:[cx,cy] (0..1, default middle), radius? (relative to the box, default 0.5), stops}` | `{type:'image', assetId, fit:'cover'|'contain'|'fill'|'tile'}` | effect fills `conic`/`noise`/`mesh` (Effect fills section).
- Colors: `'#RRGGBB'` or `'#RRGGBBAA'` (alpha in the last 2 digits, e.g. tint `#2563EB14`). rgba()/color names are rejected.
- `stroke: {color, width, align:'inside'|'center'|'outside', sides?:['top'|'right'|'bottom'|'left']}`; a one side divider = `sides:['bottom']`.
- `radius` (frame/rect): number or `[topLeft, topRight, bottomRight, bottomLeft]`.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Background', width:390, height:200, fills:[{type:'solid', color:'#0B0C0F'}, {type:'radial', center:[0.8,0.2], radius:0.6, stops:[{offset:0, color:'#2563EB66'}, {offset:1, color:'#2563EB00'}]}]});
add(b, {type:'frame', name:'Bottom line', width:'fill', height:48, stroke:{color:'#E4E7EC', width:1, align:'inside', sides:['bottom']}});
```

## Effect fills

- `{type:'conic', angle?, center?, stops}`: angle gradient; `angle` = start degrees (0 = top, clockwise, default 0), `center?:[cx,cy]` 0..1 (default middle), at least 2 stops. For gradient progress rings/donuts (ellipse `inner`) and rotating highlights.
- `{type:'noise', opacity, size?, seed?, blend?, mono?}`: seeded grain (same seed → same pixels). `opacity` 0..1 (fine grain 0.04–0.10), `size` grain size px 0.5–8 (default 1.5), `seed` integer 0..9999 (default 1), `blend` 'overlay' (default) | 'soft-light' | 'multiply' | 'screen' | 'normal', `mono` default true. Blends only with the fills below it on the same node: put it after gradient/mesh.
- `{type:'mesh', columns, rows, colors, points?}`: a color field from control points (even and smooth, no edges). `columns`/`rows` integers 2..5; `colors` exactly columns×rows colors, row by row from the top left; `points?` exactly columns×rows `[x,y]` 0..1 (default even grid). Count mismatch → SCHEMA_INVALID. Rendered as a bitmap (side ≤ 512 px) scaled to the box; on ellipse/path it follows the shape.
- Effect fill colors may be `{$token}` tokens like stops. Text on effects: put it on a calm part of the field or on a solid surface/scrim.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const hero = add(b, {type:'frame', name:'Hero / Medan', width:390, height:320, layout:'column', justify:'end', padding:24, fills:[{type:'solid', color:'#0B1020'}, {type:'mesh', columns:3, rows:2, colors:['#0B1020', '#1D4ED8', '#0B1020', '#0E7490', '#0B1020', '#0B1020'], points:[[0,0], [0.7,0.1], [1,0], [0.2,0.8], [0.6,1], [1,1]]}, {type:'noise', opacity:0.06, seed:7}]});
add(hero, {type:'text', name:'Title', content:'A quiet night', size:28, lineHeight:36, weight:600, color:'#F8FAFC'});
add(b, {type:'ellipse', name:'Progress ring', width:80, height:80, inner:0.8, startDeg:0, sweepDeg:300, fills:[{type:'conic', angle:0, stops:[{offset:0, color:'#22D3EE'}, {offset:0.83, color:'#2563EB'}, {offset:1, color:'#2563EB'}]}]});
```

## Effects

- All child nodes: `shadows[]` `{x, y, blur, spread?, color, type?:'drop'|'inner'}` (same meaning as CSS box-shadow), `opacity` 0..1, `blend`, `blur`, `backdropBlur`, `rotation` (degrees, clockwise, center pivot, does not affect layout).
- Limits: on arc/ring ellipses, paths, and icons shadows follow the shape but `spread` and `inner` are not supported; `stroke.sides` is ignored on arc ellipses and paths. Text: drop shadows only.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'frame', name:'Raised card', width:200, height:120, radius:12, fills:[{type:'solid', color:'#FFFFFF'}], shadows:[{x:0, y:4, blur:16, color:'#10182814'}]});
```

## Web page styles

- These look exactly like the CSS property of the same name, in screenshots and in exported code. Lengths marked `L` are a number (px) or `{pct:0.5}` (50% of the box).
- `filters[]` / `backdropFilters[]` (all child nodes, max 8, after `blur`/`backdropBlur`): `{type:'brightness'|'contrast'|'saturate'|'grayscale'|'sepia'|'invert'|'opacity', value}` (1 = 100%) | `{type:'hueRotate', value: degrees}` | `{type:'blur', value: px}` (the CSS value) | `{type:'dropShadow', x, y, blur, color}`.
- `mask {layers:[linear|radial|conic|image fill], composite?:'add'|'intersect'|'subtract'|'exclude'}`: see-through parts of the layers hide the node; only alpha counts. The first layer is on top, as in CSS.
- `clipPath`: `{type:'inset', top, right, bottom, left: L, radius?}` | `{type:'ellipse', radius:[L,L], center?:[L,L]}` | `{type:'polygon', points:[[L,L],…]}` | `{type:'path', d}` (px from the top left).
- `transform {matrix, origin?:[L,L]}`: 6 numbers (CSS `matrix()`) or 16 (`matrix3d()`), applied after `rotation` and flip. It only changes how the node looks: layout, bounds and neighbours stay the same. For a plain turn use `rotation`.
- Gradient and image fills: `placement {size?:[L|'auto', L|'auto'], position?:[L,L], repeat?:'both'|'x'|'y'|'none'}`, e.g. a dot grid = a radial fill with `size:[24,24], repeat:'both'`. Gradients also take `repeating:true` and `space:'oklab'|'oklch'|'srgb-linear'`; stop offsets may be outside 0..1.
- `stroke.style`: 'dashed' | 'dotted' (a path uses `strokeDasharray`).
- Text: `fills[]` paints the letters instead of `color` (gradient text); `textStroke {color, width}`; `maxLines` (cuts with …); `wrapStyle:'balance'|'pretty'`; `indent` px of the first line (negative hangs it out); `fallback:'system'` lets letters the font lacks (other scripts, emoji) be drawn with a font of the viewing computer; `features {ss01:1}` and `variations {opsz:32}`; `weight` is any whole number 1..1000 (variable fonts). In `runs[].style`: `fills`, `background` with `backgroundPadding:[vertical, horizontal]` and `backgroundRadius` (follows every line), `baselineShift` px.
- Fonts that belong to the file: `getFonts()` lists them, `setFonts()` changes them.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Headline', content:'Ship faster', size:40, lineHeight:48, weight:700, maxLines:2, wrapStyle:'balance', fills:[{type:'linear', angle:90, stops:[{offset:0, color:'#2563EB'}, {offset:1, color:'#22D3EE'}]}]});
add(b, {type:'rect', name:'Dot grid', width:360, height:160, fills:[{type:'radial', radius:0.1, stops:[{offset:0, color:'#94A3B8'}, {offset:1, color:'#94A3B800'}], placement:{size:[24,24], repeat:'both'}}], mask:{layers:[{type:'linear', angle:180, stops:[{offset:0, color:'#000000'}, {offset:1, color:'#00000000'}]}]}});
add(b, {type:'rect', name:'Photo tile', width:120, height:120, fills:[{type:'solid', color:'#2563EB'}], stroke:{color:'#0B1020', width:1, align:'inside', style:'dashed'}, filters:[{type:'saturate', value:1.4}], clipPath:{type:'ellipse', radius:[{pct:0.5},{pct:0.5}]}, transform:{matrix:[1, 0.1, 0, 1, 0, 0]}});
```

## Tokens

- `setTokens({'colors.primary':'#0F62FE', 'spacing.4':16})`; property values may be `{$token:'colors.primary'}` (the token must exist → otherwise TOKEN_UNKNOWN). get/find return references as they are.
- Typed tokens `{type, value, modes?}`: color → color; radius/gap/columnGap/rowGap/padding/size/stroke.width/icon size → radius|spacing|container|breakpoint; text size → fontSize; family/weight/lineHeight/letterSpacing → same named type. Wrong slot → SCHEMA_INVALID.
- Values per type (value and modes): color hex #RRGGBB/#RRGGBBAA; fontFamily non empty string; fontWeight 100–900 in steps of 100; lineHeight > 0; letterSpacing any number; other types number ≥ 0.
- Theme modes: `setTokenModes(['light','dark'])`, token `modes:{dark:'#000000'}`, board `themeMode:'dark'` (default is the first mode).
- Read: `getTokens()` → `{tokens, modes}`. Rename: `renameToken(from, to)` (all refs follow). From a codebase: `importCssVariables(css)` (`:root` + `[data-theme]`; CSS variable = `--` + name with `.` → `-`).

## Components

- Master = an ordinary child node with `component` (`setComponent(id, def?)`). Instance = `{type:'instance', name, componentId, props?, position?, x?, y?}`: its content is not stored and always follows the master (change the master → every instance changes, overrides stay).
- Instance content is addressed `'<instanceId>/<masterNodeId>'` (nested: `I/J/x`). `get(address)` = effective node; `update(address, patch)` = override on the outermost instance; `resetOverride(address, props?, scope?)` returns to the master (`'self'` default, `'subtree'` includes descendant layers, `'owner'` all instance overrides). move/remove/replace on instance content → SCHEMA_INVALID.
- Props `{name, type:'text'|'boolean'|'enum', default, options?, binds:[{nodeId, prop}]}`; per instance values in `props`. Slot `{name, nodeId:<frame>}`: `add('<instanceId>/<frameSlotId>', node)` fills a slot (slot content = ordinary stored nodes with their own IDs). When `variant`/`componentId` switches within one variant set, overrides move by name-path; layers without a counterpart (e.g. renamed) are dropped from the active map, while props and slot content do not change. Send explicit `overrides` in the same patch to replace the carried ones.
- `detach(instanceId)` → ordinary nodes with new IDs. Removing a master detaches all its instances in the same commit. Overrides/props that no longer match the master are ignored and reported by check LC-32.

```js
const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16, fills:[{type:'solid', color:'#F2F4F7'}]});
const t = add(k, {type:'text', name:'Title', content:'Title', size:16, lineHeight:24, weight:600});
const body = add(k, {type:'frame', name:'Body', layout:'column'});
add(body, {type:'text', name:'Text', content:'Card content', size:14, lineHeight:20});
setComponent(k, {props:[{name:'title', type:'text', default:'Title', binds:[{nodeId:t, prop:'content'}]}], slots:[{name:'body', nodeId:body}]});
const a = add(b, {type:'instance', name:'Card A', componentId:k, props:{title:'Promo'}});
update(a + '/' + t, {color:'#B42318'});
add(a + '/' + body, {type:'text', name:'Note', content:'20% off', size:14, lineHeight:20});
update(k, {fills:[{type:'solid', color:'#FFFFFF'}]});
get(a + '/' + t).content;
```

## Breakpoint

- A breakpoint board = an ordinary board with `breakpoint:{baseId,overrides?}` metadata; its stored children stay empty and the base content is drawn live at the breakpoint width. Create it with the MCP tool create_breakpoint or add(null,{type:'board',...,breakpoint:{baseId}}) (unique width per base, same page, the base is not a breakpoint).
- Its effective layers are addressed `'<breakpointBoardId>/<baseLayerId>'` (instance continuation: `'<bp>/<instanceId>/<masterLayer>'`). `get` reads the cascade value; `update` writes an override to that breakpoint only; `resetOverride` restores base+wider inheritance. Structure changes (add/move/remove/replace/duplicate on virtual addresses or breakpoint boards) are rejected — change structure in the base.
- Desktop first cascade following max-width: a narrower breakpoint inherits the override properties of wider breakpoints of the same base, then overrides them per property. `null` in an override removes the base property.

## Execute response

- Success: `{docId, rev, created:[{id, name, path}], value?, valueTruncated?, logs?, check?, bounds?, boundsTruncated?}`. `value` = the last expression value (JSON). A snippet without mutation ops does not bump rev (no check/bounds).
- `check {boards, summary:{error, warning, gate}, findings:[{level, rule, nodeId, nodeName, detail, expected}]}`: touched boards are rendered and checked before commit. Findings do not cancel the commit; fix and execute again.
- `bounds {id:[x,y,w,h]}`: rounded, board relative, for touched boards, new nodes, and changed nodes (max 60). Use it for the final height of landing boards.
- Preview `dryRun:true`: ops run on a copy and are then discarded — rev/history/undo/keep do not change. The response holds `changes {added, updated:[{…node, props}], deleted, moved, other, counts}` per node (ref `{id, type, name?, pageId, boardId}`); `other` marks non node changes (`tokens`, `comments`, `pages`). `check` findings are the same as a real commit. IDs in `added`/`created` are only valid for that preview — a real commit mints new IDs.
- Failure: full rollback; the error names line:column and carries an `editId`. Fix without resending the code: `execute({editId, edits:[{find, replace}]})` (find appears exactly once; description is inherited; empty edits = rerun; editId is lost when the daemon restarts).

## Error codes

- SCHEMA_INVALID: wrong property/key/value (the message names the path). NOT_FOUND: ID/document/asset/skill/photo does not exist. CONFLICT: concurrent change (reserved).
- NO_ACTIVE_DOC: call open_doc first. EXEC_TIMEOUT: snippet > 2 seconds. EXEC_ERROR: JavaScript error or > 5000 ops.
- ICON_UNKNOWN: the icon name does not exist (+3 suggestions). TOKEN_UNKNOWN: the token was not set with setTokens yet. FONT_MISSING: family/weight not registered or characters outside latin/latin-ext (use an icon node instead).
- RENDER_FAILED (retryable): render failed, try again. EXPORT_FAILED: writing the PNG failed. VERSION_MISMATCH: mcp version ≠ lakard (restart the service).
