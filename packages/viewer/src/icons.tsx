// Lucide style line icons (24×24, stroke 2) used by the viewer design. Inline so there is no extra dependency.
import type { CSSProperties, ReactElement } from 'react';
import { HARNESS_MARKS, harnessMarkOf, type HarnessMarkData } from './harnessMarks';
import { PARTS, type LayerIconName } from './layerIcons';

type Shape = ['path', string] | ['circle', number, number, number] | ['rect', number, number, number, number, number];

const ICONS = {
  layoutGrid: [['rect', 3, 3, 7, 7, 1], ['rect', 14, 3, 7, 7, 1], ['rect', 14, 14, 7, 7, 1], ['rect', 3, 14, 7, 7, 1]],
  list: [['path', 'M3 12h.01M3 18h.01M3 6h.01M8 12h13M8 18h13M8 6h13']],
  search: [['circle', 11, 11, 8], ['path', 'm21 21-4.3-4.3']],
  searchX: [['circle', 11, 11, 8], ['path', 'm13.5 8.5-5 5M8.5 8.5l5 5M21 21l-4.3-4.3']],
  folder: [['path', 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z']],
  folderPlus: [['path', 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'], ['path', 'M12 10v6M9 13h6']],
  folderInput: [['path', 'M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1'], ['path', 'M2 13h10m-3 3 3-3-3-3']],
  file: [['path', 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'], ['path', 'M14 2v4a2 2 0 0 0 2 2h4']],
  x: [['path', 'M18 6 6 18M6 6l12 12']],
  menu: [['path', 'M4 12h16M4 6h16M4 18h16']],
  chevronDown: [['path', 'm6 9 6 6 6-6']],
  scrollText: [['path', 'M15 12h-5M15 8h-5M19 17V5a2 2 0 0 0-2-2H4'], ['path', 'M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3']],
  calendar: [['path', 'M8 2v4M16 2v4M3 10h18'], ['rect', 3, 4, 18, 18, 2]],
  circleArrowUp: [['circle', 12, 12, 10], ['path', 'm16 12-4-4-4 4M12 16V8']],
  chevronRight: [['path', 'm9 18 6-6-6-6']],
  chevronLeft: [['path', 'm15 18-6-6 6-6']],
  pointer: [['path', 'M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z']],
  hand: [
    ['path', 'M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2'],
    ['path', 'M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2'],
    ['path', 'M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8'],
    ['path', 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'],
  ],
  plus: [['path', 'M5 12h14M12 5v14']],
  radio: [['path', 'M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M19.1 4.9C23 8.8 23 15.1 19.1 19'], ['circle', 12, 12, 2]],
  sparkles: [
    ['path', 'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z'],
    ['path', 'M20 3v4M22 5h-4M4 17v2M5 18H3'],
  ],
  gitCommit: [['circle', 12, 12, 3], ['path', 'M3 12h6M15 12h6']],
  minus: [['path', 'M5 12h14']],
  arrowDownUp: [['path', 'm3 16 4 4 4-4M7 20V4m14 4-4-4-4 4m4-4v16']],
  fit: [['path', 'M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3']],
  shieldCheck: [
    ['path', 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'],
    ['path', 'm9 12 2 2 4-4'],
  ],
  alert: [['path', 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3'], ['path', 'M12 9v4M12 17h.01']],
  circleCheck: [['circle', 12, 12, 10], ['path', 'm9 12 2 2 4-4']],
  copy: [['rect', 8, 8, 14, 14, 2], ['path', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2']],
  download: [['path', 'M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'], ['path', 'm7 10 5 5 5-5']],
  refresh: [['path', 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8'], ['path', 'M21 3v5h-5']],
  text: [['path', 'M4 7V4h16v3M9 20h6M12 4v16']],
  frame: [['path', 'M22 6H2M22 18H2M6 2v20M18 2v20']],
  square: [['rect', 3, 3, 18, 18, 2]],
  image: [['rect', 3, 3, 18, 18, 2], ['circle', 9, 9, 2], ['path', 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21']],
  shapes: [['path', 'M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z'], ['rect', 3, 14, 7, 7, 1], ['circle', 17.5, 17.5, 3.5]],
  circle: [['circle', 12, 12, 10]],
  spline: [['circle', 19, 5, 2], ['circle', 5, 19, 2], ['path', 'M5 17A12 12 0 0 1 17 5']],
  // lucide pen-tool and scissors (design section 10: Tool Pen, Open path).
  penTool: [
    ['path', 'M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z'],
    ['path', 'm18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18'],
    ['path', 'm2.3 2.3 7.286 7.286'],
    ['circle', 11, 11, 2],
  ],
  scissors: [['circle', 6, 6, 3], ['path', 'M8.12 8.12 12 12'], ['path', 'M20 4 8.12 15.88'], ['circle', 6, 18, 3], ['path', 'M14.8 14.8 20 20']],
  star: [
    ['path', 'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z'],
  ],
  board: [['rect', 2, 3, 20, 14, 2], ['path', 'M8 21h8M12 17v4']],
  wifiOff: [['path', 'M12 20h.01M8.5 16.429a5 5 0 0 1 7 0M5 12.859a10 10 0 0 1 5.17-2.69M19 12.859a10 10 0 0 0-2.007-1.523M2 8.82a15 15 0 0 1 4.177-2.643M22 8.82a15 15 0 0 0-11.288-3.764M2 2l20 20']],
  info: [['circle', 12, 12, 10], ['path', 'M12 16v-4M12 8h.01']],
  lock: [['rect', 3, 11, 18, 11, 2], ['path', 'M7 11V7a5 5 0 0 1 10 0v4']],
  plug: [['path', 'M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z']],
  clock: [['circle', 12, 12, 10], ['path', 'M12 6v6l4 2']],
  settings: [
    [
      'path',
      'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    ],
    ['circle', 12, 12, 3],
  ],
  server: [['rect', 2, 2, 20, 8, 2], ['rect', 2, 14, 20, 8, 2], ['path', 'M6 6h.01M6 18h.01']],
  activity: [['path', 'M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2']],
  cloud: [['path', 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z']],
  users: [['path', 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75'], ['circle', 9, 7, 4]],
  userPlus: [['path', 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M19 8v6M22 11h-6'], ['circle', 9, 7, 4]],
  mail: [['rect', 2, 4, 20, 16, 2], ['path', 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7']],
  mailCheck: [['path', 'M22 13V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h8'], ['path', 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7'], ['path', 'm16 19 2 2 4-4']],
  logOut: [['path', 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4'], ['path', 'm16 17 5-5-5-5'], ['path', 'M21 12H9']],
  loaderCircle: [['path', 'M21 12a9 9 0 1 1-6.219-8.56']],
  circleX: [['circle', 12, 12, 10], ['path', 'm15 9-6 6M9 9l6 6']],
  crosshair: [['circle', 12, 12, 10], ['path', 'M22 12h-4M6 12H2M12 6V2M12 22v-4']],
  squareTerminal: [['rect', 3, 3, 18, 18, 2], ['path', 'm7 11 2-2-2-2M11 13h4']],
  ellipsis: [['circle', 12, 12, 1], ['circle', 19, 12, 1], ['circle', 5, 12, 1]],
  pencil: [['path', 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z'], ['path', 'm15 5 4 4']],
  link: [['path', 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'], ['path', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71']],
  archive: [['rect', 2, 3, 20, 5, 1], ['path', 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4']],
  archiveRestore: [['rect', 2, 3, 20, 5, 1], ['path', 'M4 8v11a2 2 0 0 0 2 2h2M20 8v11a2 2 0 0 1-2 2h-2m-7-6 3-3 3 3M12 12v9']],
  trash: [['path', 'M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2']],
  history: [['path', 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8'], ['path', 'M3 3v5h5'], ['path', 'M12 7v5l4 2']],
  tag: [['path', 'M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z'], ['circle', 7.5, 7.5, 0.5]],
  rotateCcw: [['path', 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8'], ['path', 'M3 3v5h5']],
  gitCompare: [['circle', 18, 18, 3], ['circle', 6, 6, 3], ['path', 'M13 6h3a2 2 0 0 1 2 2v7'], ['path', 'M11 18H8a2 2 0 0 1-2-2V9']],
  arrowUpRight: [['path', 'M7 7h10v10M7 17 17 7']],
  check: [['path', 'M20 6 9 17l-5-5']],
  arrowUp: [['path', 'm5 12 7-7 7 7M12 19V5']],
  arrowDown: [['path', 'M12 5v14M19 12l-7 7-7-7']],
  externalLink: [['path', 'M15 3h6v6M10 14 21 3'], ['path', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6']],
  tablet: [['rect', 4, 2, 16, 20, 2], ['path', 'M12 18h.01']],
  globe: [['circle', 12, 12, 10], ['path', 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20'], ['path', 'M2 12h20']],
  monitor: [['rect', 2, 3, 20, 14, 2], ['path', 'M8 21h8M12 17v4']],
  smartphone: [['rect', 5, 2, 14, 20, 2], ['path', 'M12 18h.01']],
  undo2: [['path', 'M9 14 4 9l5-5'], ['path', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11']],
  redo2: [['path', 'm15 14 5-5-5-5'], ['path', 'M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13']],
  arrowLeftRight: [['path', 'M8 3 4 7l4 4'], ['path', 'M4 7h16'], ['path', 'm16 21 4-4-4-4'], ['path', 'M20 17H4']],
  arrowUpDown: [['path', 'm21 16-4 4-4-4'], ['path', 'M17 20V4'], ['path', 'm3 8 4-4 4 4'], ['path', 'M7 4v16']],
  hourglass: [['path', 'M5 22h14M5 2h14M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2']],
  eye: [['path', 'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0'], ['circle', 12, 12, 3]],
  columns2: [['rect', 3, 3, 18, 18, 2], ['path', 'M12 3v18']],
  squareDashed: [['path', 'M5 3a2 2 0 0 0-2 2M19 3a2 2 0 0 1 2 2M21 19a2 2 0 0 1-2 2M5 21a2 2 0 0 1-2-2M9 3h1M9 21h1M14 3h1M14 21h1M3 9v1M21 9v1M3 14v1M21 14v1']],
  arrowRight: [['path', 'M5 12h14M12 5l7 7-7 7']],
  textAlignStart: [['path', 'M21 5H3M15 12H3M17 19H3']],
  textAlignCenter: [['path', 'M21 5H3M17 12H7M19 19H5']],
  textAlignEnd: [['path', 'M21 5H3M21 12H9M21 19H7']],
  textAlignJustify: [['path', 'M3 5h18M3 12h18M3 19h18']],
  panelTop: [['rect', 3, 3, 18, 18, 2], ['path', 'M3 9h18']],
  panelRight: [['rect', 3, 3, 18, 18, 2], ['path', 'M15 3v18']],
  panelBottom: [['rect', 3, 3, 18, 18, 2], ['path', 'M3 15h18']],
  panelLeft: [['rect', 3, 3, 18, 18, 2], ['path', 'M9 3v18']],
  panelLeftClose: [['rect', 3, 3, 18, 18, 2], ['path', 'M9 3v18'], ['path', 'm16 15-3-3 3-3']],
  panelLeftOpen: [['rect', 3, 3, 18, 18, 2], ['path', 'M9 3v18'], ['path', 'm14 9 3 3-3 3']],
  panelRightClose: [['rect', 3, 3, 18, 18, 2], ['path', 'M15 3v18'], ['path', 'm8 9 3 3-3 3']],
  panelRightOpen: [['rect', 3, 3, 18, 18, 2], ['path', 'M15 3v18'], ['path', 'm10 15-3-3 3-3']],
  scan: [['path', 'M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2']],
  // Edit actions (story 6, design "Context menu" / "Align & distribute"): lucide group, ungroup, bring-to-front,
  // send-to-back, align-*, align-*-space-around.
  group: [['path', 'M3 7V5c0-1.1.9-2 2-2h2M17 3h2c1.1 0 2 .9 2 2v2M21 17v2c0 1.1-.9 2-2 2h-2M7 21H5c-1.1 0-2-.9-2-2v-2'], ['rect', 7, 7, 7, 5, 1], ['rect', 10, 12, 7, 5, 1]],
  ungroup: [['rect', 5, 4, 8, 6, 1], ['rect', 11, 14, 8, 6, 1]],
  bringForward: [['rect', 8, 8, 8, 8, 2], ['path', 'M4 10a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2M14 20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2']],
  sendBackward: [['rect', 14, 14, 8, 8, 2], ['rect', 2, 2, 8, 8, 2], ['path', 'M7 14v1a2 2 0 0 0 2 2h1M14 7h1a2 2 0 0 1 2 2v1']],
  // Figma parity (spec-canvas-shortcuts): bring-to-front/send-to-back.
  bringToFront: [['rect', 8, 8, 8, 8, 2], ['path', 'M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2']],
  sendToBack: [['rect', 8, 8, 8, 8, 2], ['path', 'M20 8a2 2 0 0 0 2-2 2 2 0 0 0-2-2h-10a2 2 0 0 0-2 2M4 8v6a2 2 0 0 0 2 2h2']],
  alignLeft: [['rect', 6, 14, 9, 6, 2], ['rect', 6, 4, 16, 6, 2], ['path', 'M2 2v20']],
  alignCenterX: [['path', 'M12 2v20M8 10H4a2 2 0 0 1-2-2V6c0-1.1.9-2 2-2h4M16 10h4a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-4M8 20H7a2 2 0 0 1-2-2v-2c0-1.1.9-2 2-2h1M16 14h1a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-1']],
  alignRight: [['rect', 2, 4, 16, 6, 2], ['rect', 9, 14, 9, 6, 2], ['path', 'M22 22V2']],
  alignTop: [['rect', 4, 6, 6, 16, 2], ['rect', 14, 6, 6, 9, 2], ['path', 'M22 2H2']],
  alignCenterY: [['path', 'M2 12h20M10 16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4M10 8V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v4M20 16v1a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-1M14 8V7c0-1.1.9-2 2-2h2a2 2 0 0 1 2 2v1']],
  alignBottom: [['rect', 4, 2, 6, 16, 2], ['rect', 14, 9, 6, 9, 2], ['path', 'M22 22H2']],
  distributeX: [['rect', 9, 7, 6, 10, 2], ['path', 'M4 22V2M20 22V2']],
  distributeY: [['rect', 7, 9, 10, 6, 2], ['path', 'M22 20H2M22 4H2']],
  layers: [
    ['path', 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z'],
    ['path', 'M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12'],
    ['path', 'M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17'],
  ],
  // Theme panel (token-theme epic story 3): token type icons and theme modes.
  palette: [
    ['path', 'M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z'],
    ['circle', 13.5, 6.5, 0.5],
    ['circle', 17.5, 10.5, 0.5],
    ['circle', 6.5, 12.5, 0.5],
    ['circle', 8.5, 7.5, 0.5],
  ],
  moveHorizontal: [['path', 'm18 8 4 4-4 4M2 12h20m-16-4-4 4 4 4']],
  box: [['path', 'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z'], ['path', 'm3.3 7 8.7 5 8.7-5M12 22V12']],
  monitorSmartphone: [['path', 'M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8M10 19v-3.96 3.15M7 19h5'], ['rect', 16, 12, 6, 10, 2]],
  type: [['path', 'M12 4v16M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2M9 20h6']],
  bold: [['path', 'M6 12h9a4 4 0 010 8H7a1 1 0 01-1-1V5a1 1 0 011-1h7a4 4 0 010 8']],
  aLargeSmall: [['path', 'm15 16 2.536-7.328a1.02 1.02 1 0 1 1.928 0L22 16M15.697 14h5.606M2 16l4.039-9.69a.5.5 0 0 1 .923 0L11 16M3.304 13h6.392']],
  pilcrow: [['path', 'M13 4v16M17 4v16M19 4H9.5a4.5 4.5 0 0 0 0 9H13']],
  space: [['path', 'M22 17v1c0 .5-.5 1-1 1H3c-.5 0-1-.5-1-1v-1']],
  sun: [['circle', 12, 12, 4], ['path', 'M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41']],
  moon: [['path', 'M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401']],
  contrast: [['circle', 12, 12, 10], ['path', 'M12 18a6 6 0 0 0 0-12v12z']],
  diamond: [['path', 'M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z']],
  // Components (design section 08): master = component, instance = diamond.
  component: [
    ['path', 'M15.536 11.293a1 1 0 0 0 0 1.414l2.376 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z'],
    ['path', 'M2.297 11.293a1 1 0 0 0 0 1.414l2.377 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414L6.088 8.916a1 1 0 0 0-1.414 0z'],
    ['path', 'M8.916 17.912a1 1 0 0 0 0 1.415l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.415l-2.377-2.376a1 1 0 0 0-1.414 0z'],
    ['path', 'M8.916 4.674a1 1 0 0 0 0 1.414l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z'],
  ],
  mousePointerClick: [
    ['path', 'M14 4.1 12 6M5.1 8l-2.9-.8M6 12l-1.9 2M7.2 2.2 8 5.1'],
    ['path', 'M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z'],
  ],
  toggleRight: [['rect', 2, 6, 20, 12, 6], ['circle', 16, 12, 2]],
  squareDashedBottom: [['path', 'M5 21a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2M9 21h1M14 21h1']],
  link2: [['path', 'M9 17H7A5 5 0 0 1 7 7h2M15 7h2a5 5 0 1 1 0 10h-2M8 12h8']],
  unlink: [['path', 'm18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71M5.17 11.75l-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71M8 2v3M2 8h3M16 19v3M19 16h3']],
  // Code export and token import (design 09 Code).
  codeXml: [['path', 'm18 16 4-4-4-4'], ['path', 'm6 8-4 4 4 4'], ['path', 'm14.5 4-5 16']],
  fileCode: [['path', 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'], ['path', 'M14 2v4a2 2 0 0 0 2 2h4'], ['path', 'M10 12.5 8 15l2 2.5'], ['path', 'm14 12.5 2 2.5-2 2.5']],
  fileType: [['path', 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'], ['path', 'M14 2v4a2 2 0 0 0 2 2h4'], ['path', 'M9 13v-1h6v1'], ['path', 'M12 12v6'], ['path', 'M11 18h2']],
  fileDown: [['path', 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'], ['path', 'M14 2v4a2 2 0 0 0 2 2h4'], ['path', 'M12 18v-6'], ['path', 'm9 15 3 3 3-3']],
  wind: [['path', 'M12.8 19.6A2 2 0 1 0 14 16H2'], ['path', 'M17.5 8a2.5 2.5 0 1 1 2 4H2'], ['path', 'M9.8 4.4A2 2 0 1 1 11 8H2']],
  clipboard: [['rect', 8, 2, 8, 4, 1], ['path', 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2']],
  clipboardCheck: [['rect', 8, 2, 8, 4, 1], ['path', 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2'], ['path', 'm9 14 2 2 4-4']],
  code: [['path', 'm16 18 6-6-6-6M8 6l-6 6 6 6']],
  imageOff: [['path', 'M2 2l20 20'], ['path', 'M10.41 10.41a2 2 0 1 1-2.83-2.83'], ['path', 'M13.5 13.5 6 21'], ['path', 'M18 12l3 3'], ['path', 'M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59'], ['path', 'M21 15V5a2 2 0 0 0-2-2H9']],
  clipboardPaste: [['path', 'M11 14h10'], ['path', 'M16 4h2a2 2 0 0 1 2 2v1.344'], ['path', 'm17 18 4-4-4-4'], ['path', 'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113'], ['rect', 8, 2, 8, 4, 1]],
  // Comments (story 9.4): lucide message-circle / send-horizontal (send reply).
  messageCircle: [['path', 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z']],
  sendHorizontal: [['path', 'M3.714 3.048a.498.498 0 0 0-.683.627l2.843 8.627a2 2 0 0 1 0 1.396l-2.842 8.627a.498.498 0 0 0 .682.627l18-8.5a.5.5 0 0 0 0-.904z'], ['path', 'M6 12h16']],
  paintbrush: [
    ['path', 'm14.622 17.897-10.68-2.913'],
    ['path', 'M18.376 2.622a1 1 0 1 1 3.002 3.002L17.36 9.643a.5.5 0 0 0 0 .707l.944.944a2.41 2.41 0 0 1 0 3.408l-.944.944a.5.5 0 0 1-.707 0L8.354 7.348a.5.5 0 0 1 0-.707l.944-.944a2.41 2.41 0 0 1 3.408 0l.944.944a.5.5 0 0 0 .707 0z'],
    ['path', 'M9 8c-1.804 2.71-3.97 3.46-6.583 3.948a.507.507 0 0 0-.302.819l7.32 8.883a1 1 0 0 0 1.185.204C12.735 20.405 16 16.792 16 15'],
  ],
  // Prototype (spec-prototype-mode): Present button and flow start flag on the canvas.
  play: [['path', 'm6 4 14 8-14 8V4z']],
  pause: [['rect', 6, 4, 4, 16, 1], ['rect', 14, 4, 4, 16, 1]],
  flag: [['path', 'M4 22V4c4-2 8 2 16 0v12c-8 2-12-2-16 0']],
  // Figma-like Design panel (spec-design-panel-figma): field row, toggle and effect icons.
  gripVertical: [['circle', 9, 5, 1], ['circle', 9, 12, 1], ['circle', 9, 19, 1], ['circle', 15, 5, 1], ['circle', 15, 12, 1], ['circle', 15, 19, 1]],
  pipette: [['path', 'm2 22 1-1h3l9-9'], ['path', 'M3 21v-3l9-9'], ['path', 'm15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z']],
  droplet: [['path', 'M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z']],
  blend: [['circle', 15, 9, 6], ['circle', 9, 15, 6]],
  paintSolid: [['rect', 4, 4, 16, 16, 3], ['path', 'M8 8h8v8H8z']],
  paintLinear: [['rect', 4, 4, 16, 16, 3], ['path', 'M4 15 15 4M9 20 20 9']],
  paintRadial: [['rect', 4, 4, 16, 16, 3], ['circle', 12, 12, 4]],
  eyeOff: [['path', 'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49'], ['path', 'M14.084 14.158a3 3 0 0 1-4.242-4.242'], ['path', 'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143'], ['path', 'm2 2 20 20']],
  unlock: [['rect', 3, 11, 18, 11, 2], ['path', 'M7 11V7a5 5 0 0 1 9.9-1']],
  flipHorizontal: [['path', 'M8 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h3'], ['path', 'M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3'], ['path', 'M12 20v2M12 14v2M12 8v2M12 2v2']],
  flipVertical: [['path', 'M21 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v3'], ['path', 'M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3'], ['path', 'M4 12H2M10 12H8M16 12h-2M22 12h-2']],
  rotateCw: [['path', 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8'], ['path', 'M21 3v5h-5']],
  upload: [['path', 'M12 3v12'], ['path', 'm17 8-5-5-5 5'], ['path', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4']],
  variables: [['path', 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z'], ['circle', 12, 12, 3]],
  settings2: [['path', 'M20 7h-9'], ['path', 'M14 17H5'], ['circle', 17, 17, 3], ['circle', 7, 7, 3]],
  moveVertical: [['path', 'm8 18 4 4 4-4'], ['path', 'm8 6 4-4 4 4'], ['path', 'M12 2v20']],
  betweenHorizontalStart: [['rect', 3, 8, 7, 13, 1], ['path', 'm15 2-3 3 3 3'], ['rect', 14, 8, 7, 13, 1]],
  betweenVerticalStart: [['rect', 8, 3, 13, 7, 1], ['path', 'm9 22-3-3 3-3'], ['rect', 8, 14, 13, 7, 1]],
  wrapText: [['path', 'm16 16-2 2 2 2'], ['path', 'M3 12h15a3 3 0 1 1 0 6h-4'], ['path', 'M3 18h7'], ['path', 'M3 6h18']],
  stretchVertical: [['rect', 4, 2, 6, 20, 2], ['rect', 14, 2, 6, 20, 2]],
  squareRoundCorner: [['path', 'M21 11a8 8 0 0 0-8-8'], ['path', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4']],
  arrowUpLeft: [['path', 'M7 17V7h10'], ['path', 'M17 17 7 7']],
  arrowDownLeft: [['path', 'M17 7 7 17'], ['path', 'M17 17H7V7']],
  arrowDownRight: [['path', 'm7 7 10 10'], ['path', 'M17 7v10H7']],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16, className, style }: { name: IconName; size?: number; className?: string; style?: CSSProperties }): ReactElement {
  const shapes: Shape[] = ICONS[name];
  return (
    <svg
      className={className}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {shapes.map((s, i) =>
        s[0] === 'path' ? <path key={i} d={s[1]} /> : s[0] === 'circle' ? <circle key={i} cx={s[1]} cy={s[2]} r={s[3]} /> : <rect key={i} x={s[1]} y={s[2]} width={s[3]} height={s[4]} rx={s[5]} />,
      )}
    </svg>
  );
}

/**
 * Sign-in provider brand marks (spec-first-run-signin): fill based, not lucide strokes —
 * `google` uses the official multicolor, `github` follows `currentColor`. Not from
 * `@lakar/icons` (the dependency direction ban still applies); inline paths from the official marks.
 */
const BRAND_ICONS = {
  google: [
    ['#4285F4', 'M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z'],
    ['#34A853', 'M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z'],
    ['#FBBC05', 'M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z'],
    ['#EA4335', 'M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z'],
  ],
  github: [
    [
      'currentColor',
      'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
    ],
  ],
} as const satisfies Record<string, readonly (readonly [string, string])[]>;

export type BrandIconName = keyof typeof BRAND_ICONS;

export function BrandIcon({ name, size = 16, className }: { name: BrandIconName; size?: number; className?: string }): ReactElement {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {BRAND_ICONS[name].map(([fill, d], i) => (
        <path key={i} fill={fill} d={d} />
      ))}
    </svg>
  );
}

/**
 * Harness brand mark (monochrome `currentColor`, `harnessMarks.ts`) for colored agent tiles; unknown client →
 * `squareTerminal` icon. `aria-hidden`: the harness name is already written next to the tile.
 */
export function HarnessMark({ client, size = 16, className }: { client: string | undefined; size?: number; className?: string }): ReactElement {
  const name = harnessMarkOf(client);
  if (name === undefined) return <Icon name="squareTerminal" size={size} className={className} />;
  const mark: HarnessMarkData = HARNESS_MARKS[name];
  const rule = mark.evenodd ? 'evenodd' : undefined;
  return (
    <svg data-harness={name} className={className} width={size} height={size} viewBox={mark.viewBox} aria-hidden="true" focusable="false">
      {mark.paths.map((d, i) => (
        <path key={i} fill="currentColor" fillRule={rule} clipRule={rule} d={d} />
      ))}
    </svg>
  );
}

/** 16×16 layer type glyph for Layers tree rows (path data in layerIcons.ts; 16px slot, 28px row). */
export function LayerIcon({ name, size = 16, className, style }: { name: LayerIconName; size?: number; className?: string; style?: CSSProperties }): ReactElement {
  return (
    <svg data-icon={name} className={className} style={style} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PARTS[name].map((p, i) => (
        <path key={i} d={p.d} fill={p.paint === 'fill' ? 'currentColor' : 'none'} stroke={p.paint === 'fill' ? 'none' : 'currentColor'} strokeDasharray={p.dash?.join(' ')} />
      ))}
    </svg>
  );
}

/** Node type icon for Layers and Inspect. */
export const NODE_ICON: Record<string, IconName> = {
  // Design (Layer Row): a board uses the frame icon (#), same as a frame.
  board: 'frame',
  frame: 'frame',
  text: 'text',
  rect: 'square',
  ellipse: 'circle',
  path: 'spline',
  icon: 'star',
};

/** The real Lakar logo (design/Lakar.svg): calligraphic "L" script, filled via currentColor. */
export function LakarMark({ size = 16, className, style }: { size?: number; className?: string; style?: CSSProperties }): ReactElement {
  return (
    <svg className={className} style={style} width={size} height={size} viewBox="125.17 12.32 1247.05 1478.38" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M 125.167969 1157.773438 C 227.242188 1119.96875 326.761719 1065.089844 423.726562 993.148438 C 449.566406 973.976562 474.441406 954.175781 498.355469 933.75 C 481.4375 850.15625 470.90625 760.269531 466.761719 664.085938 C 461.210938 535.417969 467.597656 410.429688 485.914062 289.132812 C 498.738281 212.164062 527.070312 149.054688 570.898438 99.792969 C 614.945312 50.289062 667.792969 21.132812 729.441406 12.324219 C 790.945312 3.539062 847.742188 16.582031 899.832031 51.453125 C 951.90625 86.3125 988.511719 136.976562 1009.644531 203.445312 C 1041.074219 309.820312 1037.332031 424.664062 998.417969 547.972656 C 964.105469 656.707031 904.867188 764.628906 820.710938 871.734375 C 786.4375 915.355469 749.441406 957.09375 709.726562 996.941406 C 770.089844 1199.390625 864.472656 1300.617188 992.878906 1300.617188 C 1085.566406 1300.617188 1162.976562 1262.648438 1225.105469 1186.714844 L 1372.21875 1307.078125 C 1272.066406 1429.492188 1145.621094 1490.695312 992.878906 1490.695312 C 872.675781 1490.695312 770.035156 1444.085938 684.953125 1350.867188 C 632.78125 1293.710938 589.515625 1220.796875 555.148438 1132.125 C 549.140625 1136.714844 543.085938 1141.269531 536.992188 1145.792969 C 425.492188 1228.523438 310.222656 1291.933594 191.183594 1336.019531 Z M 664.476562 762.835938 C 666.746094 760 669.003906 757.152344 671.25 754.296875 C 741.144531 665.339844 789.777344 577.496094 817.148438 490.769531 C 844.414062 404.378906 847.816406 326.554688 827.355469 257.304688 C 820.429688 235.582031 809.339844 219.613281 794.09375 209.40625 C 782.351562 201.546875 769.761719 198.574219 756.324219 200.496094 C 740.59375 202.742188 726.121094 211.292969 712.902344 226.144531 C 693.386719 248.082031 680.222656 279.492188 673.40625 320.378906 C 657.226562 427.636719 651.644531 539.476562 656.664062 655.902344 C 658.246094 692.679688 660.851562 728.324219 664.476562 762.835938 Z M 664.476562 762.835938 " />
    </svg>
  );
}
