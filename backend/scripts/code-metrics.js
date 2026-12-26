const fs = require("fs");
const path = require("path");

const SOURCE_DIR = path.join(__dirname, "..", "src");

function getJavaScriptFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const fullPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        return getJavaScriptFiles(fullPath);
      }

      return entry.isFile() && entry.name.endsWith(".js")
        ? [fullPath]
        : [];
    });
}

function measureFile(filePath) {
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);

  const blankLines = lines.filter((line) => !line.trim()).length;

  const commentLines = lines.filter((line) => {
    const trimmed = line.trim();
    return (
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("*/")
    );
  }).length;

  const codeLines = lines.length - blankLines - commentLines;

  const functions =
    (content.match(/\bfunction\b/g) || []).length +
    (content.match(/=>/g) || []).length;

  const todos = (content.match(/\bTODO\b/gi) || []).length;
  const fixmes = (content.match(/\bFIXME\b/gi) || []).length;

  return {
    file: path.relative(path.join(__dirname, ".."), filePath),
    lines: lines.length,
    codeLines,
    blankLines,
    commentLines,
    functions,
    todos,
    fixmes,
  };
}

if (!fs.existsSync(SOURCE_DIR)) {
  console.error("Source directory not found:", SOURCE_DIR);
  process.exit(1);
}

const files = getJavaScriptFiles(SOURCE_DIR).map(measureFile);

const totals = files.reduce(
  (result, file) => {
    for (const key of [
      "lines",
      "codeLines",
      "blankLines",
      "commentLines",
      "functions",
      "todos",
      "fixmes",
    ]) {
      result[key] += file[key];
    }

    return result;
  },
  {
    lines: 0,
    codeLines: 0,
    blankLines: 0,
    commentLines: 0,
    functions: 0,
    todos: 0,
    fixmes: 0,
  }
);

console.log("\n========== CINEBOOK CODE METRICS ==========\n");
console.log("Source directory: src/");
console.log("JavaScript files:", files.length);

console.log("\n--- TOTAL METRICS ---");
console.table(totals);

console.log("\n--- FILE-BY-FILE METRICS ---");
console.table(
  files.sort((a, b) => b.codeLines - a.codeLines)
);

console.log("===========================================\n");
