// Regenerate from the repository root with Node.js.
// npm install --prefix docs/whiteboard --ignore-scripts --no-save --package-lock=false @fontsource/kalam@6.0.0 opentype.js@1.3.4 wawoff2@2.0.1
// node docs/whiteboard/draw.cjs
// The marker lettering uses Kalam (Indian Type Foundry, SIL OFL 1.1).
const fs = require("node:fs");
const path = require("node:path");
const opentype = require("opentype.js");
const woff = require("wawoff2");

const ink = "#192939";
const blue = "#195fb5";
const green = "#007857";
const orange = "#bd501c";

const lanes = [
  { name: "Main",  y: 49,  color: blue,   tint: "#d2e9ff", note: "Reads and updates context" },
  { name: "Side",  y: 123, color: green,  tint: "#bdf1dc", note: "Uses context, stays separate" },
  { name: "Fresh", y: 197, color: orange, tint: "#ffe0bd", note: "No history or tools" },
];

async function loadFont(weight) {
  const file = require.resolve(`@fontsource/kalam/files/kalam-latin-${weight}-normal.woff2`);
  const bytes = await woff.decompress(fs.readFileSync(file));
  return opentype.parse(Uint8Array.from(bytes).buffer);
}

const stroke = (d, color = ink, width = 3, fill = "none") =>
  `<path d="${d}" stroke="${color}" stroke-width="${width}" fill="${fill}"/>`;

// Each route has its own marker sketch so color isn't needed to read the diagram.
const icons = {
  Main: "M-12 -13Q-4 -16 1 -11Q7 -15 16 -13L16 12Q8 10 1 15Q-5 11 -14 13L-14 -13ZM1 -10L1 14M-10 -6L-4 -5M-10 0L-4 1M6 -5L12 -6M6 1L12 0",
  Side: "M-10 10Q-12 1 -10 -12M-10 4C-8 -5 12 5 12 -10M-14 -9L-10 -14L-5 -9M7 -7L12 -13L17 -7M-10 9C-17 9 -17 18 -10 18C-4 18 -4 9 -10 9Z",
  Fresh: "M-4 -12Q-3 0 8 2Q-2 4 -4 16Q-7 5 -16 3Q-6 0 -4 -12ZM12 -17Q12 -12 18 -10Q12 -10 11 -3Q10 -9 5 -10Q10 -12 12 -17Z",
};

async function draw() {
  const pen = await loadFont(400);
  const bold = await loadFont(700);
  // Outlined labels render identically on GitHub, offline and on a phone.
  function label(text, x, y, size, font = pen, color = ink, centered = false) {
    const start = x - (centered ? font.getAdvanceWidth(text, size) / 2 : 0);
    const outline = font.getPath(text, start, y, size).toPathData(1);
    return `<path aria-label="${text}" fill="${color}" d="${outline}"/>`;
  }
  const rows = lanes.map(({ name, y, color, tint, note }) => `
    <g id="${name.toLowerCase()}" transform="translate(0 ${y})">
      <g transform="translate(380 0)">${stroke(icons[name], color, 2.8)}</g>
      ${stroke("M410 10Q444 6 475 8", tint, 12)}
      ${label(name, 409, 9, 28, bold, color)}
      ${label(note, 501, 9, 23)}
    </g>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="806" height="246" viewBox="0 0 806 246" role="img" aria-labelledby="title desc">
  <title id="title">How Context Router works</title>
  <desc id="desc">Local Laya routes a prompt to Main, which reads and updates project context, Side, which uses context but keeps the exchange separate, or Fresh, which has no history or tools.</desc>
  <defs><pattern id="dots" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="9" cy="9" r="1" fill="#dee4e8"/></pattern></defs>
  <rect width="806" height="246" rx="14" fill="#fff"/>
  <rect width="806" height="246" rx="14" fill="url(#dots)"/>
  <g stroke-linecap="round" stroke-linejoin="round">
    <g id="prompt" transform="rotate(-2 94 122)">
      ${stroke("M29 93Q103 89 155 94Q165 94 165 104L164 142Q163 152 153 151L71 151L47 169L51 151L31 151Q19 151 20 139L21 103Q20 95 29 93Z", ink, 3.3, "#fff")}
      ${label("Your prompt", 92, 129, 22, bold, ink, true)}
    </g>
    ${stroke("M176 124Q192 120 205 123M197 116L206 123L197 130")}
    <g id="classifier">
      ${stroke("M295 88C257 76 217 89 216 120C211 150 248 169 281 157C325 143 326 99 289 88C267 81 242 84 232 92", ink, 3.4, "#fff")}
      ${stroke("M237 134Q263 130 292 132", "#ffe28b", 13)}
      ${label("Laya", 265, 131, 34, bold, ink, true)}
      ${label("on device", 264, 189, 18, pen, ink, true)}
      ${stroke("M241 71L235 61M258 66L258 51M274 69L280 58", ink, 2.8)}
    </g>
    ${stroke("M303 94C321 82 315 52 349 49M339 42L350 49L341 58", blue, 3.5)}
    ${stroke("M324 123Q336 121 350 123M341 116L351 123L341 130", green, 3.5)}
    ${stroke("M302 153C320 163 318 194 350 196M342 188L351 196L340 203", orange, 3.5)}
${rows}
  </g>
</svg>\n`;
  fs.writeFileSync(path.join(__dirname, "routes.svg"), svg);
}

draw().catch((error) => { console.error(error); process.exitCode = 1; });
