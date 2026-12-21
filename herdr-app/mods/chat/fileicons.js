function glyphMap(groups) {
  const glyphs = new Map();
  for (const [glyph, keys] of Object.entries(groups)) {
    for (const key of keys.split(" ")) glyphs.set(key.toLowerCase(), glyph);
  }
  return glyphs;
}

const names = glyphMap({
  "babel": ".babelrc .babelrc.json babel.config.cjs babel.config.js babel.config.json babel.config.mjs",
  "bash": ".bash_profile .bashrc .zprofile .zshenv .zshrc",
  "biome": "biome.json biome.jsonc",
  "bootstrap": "bootstrap.bundle.js bootstrap.bundle.min.js bootstrap.css bootstrap.js bootstrap.min.css bootstrap.min.js",
  "browserslist": ".browserslistrc",
  "bun": "bun.lock bun.lockb",
  "claude": "claude.md",
  "docker": ".dockerignore compose.yaml compose.yml docker-compose.override.yml docker-compose.yaml docker-compose.yml dockerfile",
  "eslint": ".eslintignore .eslintrc .eslintrc.cjs .eslintrc.js .eslintrc.json .eslintrc.yaml .eslintrc.yml eslint.config.cjs eslint.config.js eslint.config.mjs eslint.config.mts eslint.config.ts",
  "git": ".gitattributes .gitignore .gitkeep .gitmodules",
  "markdown": "readme.md",
  "nextjs": "next.config.js next.config.mjs next.config.mts next.config.ts",
  "npm": "package.json",
  "oxc": ".oxfmtrc.json .oxfmtrc.jsonc .oxlintrc.json .oxlintrc.jsonc oxfmt.config.mts oxfmt.config.ts oxlint.config.mts oxlint.config.ts",
  "postcss": ".postcssrc .postcssrc.json .postcssrc.yaml .postcssrc.yml postcss.config.cjs postcss.config.js postcss.config.mjs postcss.config.ts",
  "prettier": ".prettierignore .prettierrc .prettierrc.cjs .prettierrc.js .prettierrc.json .prettierrc.mjs .prettierrc.yaml .prettierrc.yml prettier.config.cjs prettier.config.js prettier.config.mjs",
  "ruby": "gemfile rakefile",
  "stylelint": ".stylelintignore .stylelintrc .stylelintrc.cjs .stylelintrc.js .stylelintrc.json .stylelintrc.mjs .stylelintrc.yaml .stylelintrc.yml stylelint.config.cjs stylelint.config.js stylelint.config.mjs",
  "svgo": "svgo.config.cjs svgo.config.js svgo.config.mjs svgo.config.ts",
  "tailwind": "tailwind.config.cjs tailwind.config.js tailwind.config.mjs tailwind.config.ts",
  "terraform": ".terraform.lock.hcl",
  "typescript": "tsconfig.json",
  "vite": "vite.config.js vite.config.mjs vite.config.mts vite.config.ts",
  "webpack": "webpack.config.babel.js webpack.config.cjs webpack.config.js webpack.config.mjs webpack.config.ts",
  "agents": "agents.md",
  "elixir": "mix.lock",
  "pnpm": "pnpm-lock.yaml pnpm-lock.yml pnpm-workspace.yaml pnpm-workspace.yml pnpmfile.cjs pnpmfile.js",
  "rolldown": "rolldown.config.cjs rolldown.config.cts rolldown.config.js rolldown.config.mjs rolldown.config.mts rolldown.config.ts",
  "toml": ".prettierrc.toml bunfig.toml",
  "vitest": "vitest.config.cjs vitest.config.cts vitest.config.js vitest.config.mjs vitest.config.mts vitest.config.ts vitest.workspace.js vitest.workspace.mjs vitest.workspace.mts vitest.workspace.ts",
});

const extensions = glyphMap({
  "astro": "astro",
  "bash": "bash csh fish ksh sh zsh",
  "c": "c h",
  "cpp": "cc cpp cxx hh hpp hxx inl",
  "css": "css less postcss styl",
  "database": "db sql sqlite sqlite3",
  "default": "AUTHORS CHANGELOG CONTRIBUTORS LICENSE",
  "font": "eot otf ttf woff woff2",
  "go": "go",
  "graphql": "gql graphql",
  "html": "htm html xhtml",
  "image": "avif bmp gif heic heif icns ico jpeg jpg png tif tiff webp",
  "javascript": "cjs js mjs",
  "json": "json json5 jsonc jsonl",
  "markdown": "markdown md mdx mdx.tsx",
  "mcp": "mcp",
  "python": "py pyi pyw pyx",
  "react": "jsx tsx",
  "ruby": "erb gemspec rake rb",
  "rust": "rs",
  "sass": "sass scss",
  "svelte": "svelte",
  "svg": "svg",
  "swift": "swift",
  "terraform": "tf tfstate tfvars",
  "text": "cfg conf editorconfig env env.development env.local env.production ini log rst txt",
  "typescript": "cts mts ts",
  "vscode": "code-workspace",
  "vue": "vue",
  "wasm": "wasm wast wat",
  "yml": "yaml yml",
  "zig": "zig",
  "zip": "7z bz2 gz jar rar tar tgz war xz zip",
  "csharp": "cs csx",
  "dart": "dart",
  "diff": "diff patch",
  "elixir": "ex exs",
  "epub": "epub",
  "haskell": "hs lhs",
  "java": "java",
  "javascript-test": "spec.js spec.jsx test.js test.jsx",
  "kotlin": "kt kts",
  "lua": "lua luau",
  "objc": "m mm",
  "pdf": "pdf",
  "php": "php",
  "powershell": "ps1 psd1 psm1",
  "r": "r",
  "scala": "scala",
  "slides": "odp ppt pptx",
  "spreadsheet": "csv ods tsv xls xlsx",
  "toml": "toml",
  "typescript-test": "spec.ts spec.tsx test.ts test.tsx",
  "video": "avi m2t m2ts m4v mkv mov mp4 ogv webm",
  "word": "doc docx odt rtf",
  "xml": "xml xsd xsl xslt",
});

export function fileGlyph(path) {
  if (/[\\/]$|\.app$/i.test(path)) return "folder";
  const name = path.split(/[\\/]/).pop().toLowerCase();
  let glyph = names.get(name);
  for (let pos = name.indexOf("."); !glyph && pos >= 0; pos = name.indexOf(".", pos + 1)) {
    glyph = extensions.get(name.slice(pos + 1));
  }
  return glyph ? "files/" + glyph : "file-text";
}

const colors = {
  "typescript-test": ["#d52c36", "#ff6762"],
  "javascript-test": ["#d52c36", "#ff6762"],
  "csharp": ["#a631be", "#d568ea"],
  "elixir": ["#a631be", "#d568ea"],
  "kotlin": ["#d32a61", "#ff678d"],
  "objc": ["#d5512f", "#ff8c5b"],
  "pnpm": ["#d47628", "#ffa359"],
  "vitest": ["#199f43", "#5ecc71"],
  "rolldown": ["#d5512f", "#ff8c5b"],
  "video": ["#a631be", "#a631be"],
  "astro": ["#a631be", "#d568ea"],
  "babel": ["#d5a910", "#ffd452"],
  "bash": ["#199f43", "#5ecc71"],
  "biome": ["#1a85d4", "#69b1ff"],
  "bootstrap": ["#693acf", "#9d6afb"],
  "browserslist": ["#d5a910", "#ffd452"],
  "bun": ["#594c5b", "#79697b"],
  "c": ["#1a85d4", "#69b1ff"],
  "claude": ["#d47628", "#ffa359"],
  "cpp": ["#1a85d4", "#69b1ff"],
  "css": ["#693acf", "#9d6afb"],
  "database": ["#a631be", "#d568ea"],
  "default": ["#84848a", "#adadb1"],
  "docker": ["#1a85d4", "#69b1ff"],
  "eslint": ["#693acf", "#9d6afb"],
  "git": ["#ff8c5b", "#ff8c5b"],
  "go": ["#1ca1c7", "#68cdf2"],
  "graphql": ["#d32a61", "#ff678d"],
  "html": ["#d47628", "#ffa359"],
  "image": ["#d32a61", "#ff678d"],
  "javascript": ["#d5a910", "#ffd452"],
  "json": ["#d47628", "#ffa359"],
  "markdown": ["#199f43", "#5ecc71"],
  "mcp": ["#17a5af", "#64d1db"],
  "nextjs": ["#84848a", "#adadb1"],
  "npm": ["#d52c36", "#ff6762"],
  "oxc": ["#1ca1c7", "#68cdf2"],
  "postcss": ["#d52c36", "#ff6762"],
  "prettier": ["#17a5af", "#64d1db"],
  "python": ["#1a85d4", "#69b1ff"],
  "react": ["#1ca1c7", "#68cdf2"],
  "ruby": ["#d52c36", "#ff6762"],
  "rust": ["#d47628", "#ffa359"],
  "sass": ["#d32a61", "#ff678d"],
  "stylelint": ["#84848a", "#adadb1"],
  "svelte": ["#d52c36", "#ff6762"],
  "svg": ["#d47628", "#ffa359"],
  "svgo": ["#199f43", "#5ecc71"],
  "swift": ["#d47628", "#ffa359"],
  "table": ["#17a5af", "#64d1db"],
  "tailwind": ["#1ca1c7", "#68cdf2"],
  "terraform": ["#693acf", "#9d6afb"],
  "text": ["#84848a", "#adadb1"],
  "typescript": ["#1a85d4", "#69b1ff"],
  "vite": ["#a631be", "#d568ea"],
  "vscode": ["#1a85d4", "#69b1ff"],
  "vue": ["#199f43", "#5ecc71"],
  "wasm": ["#693acf", "#9d6afb"],
  "webpack": ["#1a85d4", "#69b1ff"],
  "yml": ["#d52c36", "#ff6762"],
  "zig": ["#d47628", "#ffa359"],
  "zip": ["#d47628", "#ffa359"],
  "diff": ["#199f43", "#5ecc71"],
  "xml": ["#d47628", "#ffa359"],
  "dart": ["#1ca1c7", "#68cdf2"],
  "haskell": ["#693acf", "#9d6afb"],
  "java": ["#d47628", "#ffa359"],
  "lua": ["#1a85d4", "#69b1ff"],
  "php": ["#693acf", "#9d6afb"],
  "powershell": ["#1a85d4", "#69b1ff"],
  "r": ["#1a85d4", "#69b1ff"],
  "scala": ["#d52c36", "#ff6762"],
  "toml": ["#84848a", "#adadb1"],
  "pdf": ["#d52c36", "#ff6762"],
  "word": ["#1a85d4", "#69b1ff"],
  "spreadsheet": ["#199f43", "#5ecc71"],
  "slides": ["#d47628", "#ffa359"],
  "epub": ["#693acf", "#9d6afb"],
};

export function fileColor(glyph, dark) {
  const name = glyph.slice(6);
  const pair = colors[name];
  return pair?.[dark ? 1 : 0];
}

const languages = { bash: "sh", shell: "sh", shellscript: "sh", csharp: "cs", elixir: "ex",
  haskell: "hs", javascript: "js", kotlin: "kt", markdown: "md", plaintext: "txt",
  powershell: "ps1", python: "py", ruby: "rb", rust: "rs", typescript: "ts", yaml: "yml" };

export function fenceGlyph(lang, title) {
  if (title) return fileGlyph(title);
  const id = lang?.toLowerCase() ?? "";
  const ext = Object.hasOwn(languages, id) ? languages[id] : id;
  const glyph = fileGlyph(id === "dockerfile" ? id : "file." + ext);
  return glyph === "file-text" || glyph === "files/default" ? null : glyph;
}
