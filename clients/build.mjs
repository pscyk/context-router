import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
mkdirSync("dist", { recursive: true });
execFileSync(
	process.execPath,
	[fileURLToPath(import.meta.resolve("typescript/bin/tsc")), "-p", "tsconfig.build.json"],
	{
		stdio: "inherit",
	},
);
for (const file of ["plugins", "install.mjs", "install.sh", "Fresh.swift"]) {
	cpSync(file, "dist/" + file, { recursive: true });
}
for (const file of ["worker.py", "requirements.txt", "model.sha256", "setup-model.py"])
	cpSync("../" + file, "dist/" + file);
writeFileSync(
	"dist/package.json",
	JSON.stringify({ name: "context-router-clients", private: true, type: "module" }) + "\n",
);
writeFileSync(
	"dist/README.md",
	readFileSync("README.md", "utf8").replace(
		"../docs/classifiers.md",
		"https://github.com/pscyk/context-router/blob/main/docs/classifiers.md",
	),
);
writeFileSync("dist/router.mjs", 'import "./clients/cli.js";\n');
console.log("Built clients/dist. Run node clients/dist/install.mjs to install the launchers.");
