import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
process.chdir(root);
mkdirSync("dist", { recursive: true });
execFileSync(
	"bun",
	["build", "index.ts", "--target=bun", "--external", "@opencode/plugin", "--outfile=dist/index.js"],
	{ stdio: "inherit" },
);
for (const file of ["worker.py", "model.sha256", "requirements.txt", "setup-model.py"])
	copyFileSync("../" + file, "dist/" + file);
for (const file of ["tui.tsx", "setup.sh", "README.md"]) copyFileSync(file, "dist/" + file);
const { name, version, type, description, dependencies } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync(
	"dist/package.json",
	JSON.stringify(
		{ name, version, type, description, exports: { ".": "./index.js", "./tui": "./tui.tsx" }, dependencies },
		null,
		2,
	) + "\n",
);
