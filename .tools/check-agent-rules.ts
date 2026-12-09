import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const errors: string[] = [];

function walkFiles(dir: string, exts: string[], ignoreDirs = new Set(["node_modules", "dist", "dist-client", "dist-server", ".git", "coverage"])): string[] {
  const result: string[] = [];
  if (!fs.existsSync(dir)) return result;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!ignoreDirs.has(entry.name)) {
        result.push(...walkFiles(full, exts, ignoreDirs));
      }
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      result.push(full);
    }
  }
  return result;
}

function rel(filePath: string): string {
  return path.relative(ROOT, filePath).replace(/\\/g, "/");
}

// 1. Синхронизация .agentignore и .geminiignore
function checkIgnoreSync(): void {
  const aPath = path.join(ROOT, ".agentignore");
  const gPath = path.join(ROOT, ".geminiignore");
  if (!fs.existsSync(aPath) || !fs.existsSync(gPath)) {
    errors.push("Отсутствует .agentignore или .geminiignore");
    return;
  }
  const normalize = (content: string) =>
    content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"))
      .sort();

  const aRules = normalize(fs.readFileSync(aPath, "utf8"));
  const gRules = normalize(fs.readFileSync(gPath, "utf8"));
  if (JSON.stringify(aRules) !== JSON.stringify(gRules)) {
    errors.push(".agentignore и .geminiignore рассинхронизированы");
  }
}

// 2. Проверка ссылок file:/// в .agents/, GEMINI.md, ARCHITECTURE.md, docs/, .tasks/
function checkMarkdownLinks(): void {
  const mdFiles = [
    path.join(ROOT, "GEMINI.md"),
    path.join(ROOT, "ARCHITECTURE.md"),
    ...walkFiles(path.join(ROOT, ".agents"), [".md"]),
    ...walkFiles(path.join(ROOT, ".tasks"), [".md"]),
    ...walkFiles(path.join(ROOT, "docs"), [".md"]),
  ].filter((p) => fs.existsSync(p));

  const fileUrlRegex = /\]\(file:\/\/([^)#\s]+)(?:#[^)]*)?\)/g;

  for (const file of mdFiles) {
    const content = fs.readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/);
    let inCodeBlock = false;
    lines.forEach((line, idx) => {
      if (line.trim().startsWith("```")) {
        inCodeBlock = !inCodeBlock;
        return;
      }
      if (inCodeBlock) return;
      const lineWithoutInlineCode = line.replace(/`[^`]*`/g, "");
      let match: RegExpExecArray | null;
      fileUrlRegex.lastIndex = 0;
      while ((match = fileUrlRegex.exec(lineWithoutInlineCode)) !== null) {
        const rawWithSlash = decodeURIComponent(match[1]);
        if (!rawWithSlash.startsWith("/")) {
          errors.push(`Битая ссылка (ожидался префикс file:///) в ${rel(file)}:${idx + 1} -> file://${rawWithSlash}`);
          continue;
        }
        const rawTarget = rawWithSlash.slice(1);
        const hasTraversal = rawTarget.split(/[\\/]/).some((seg) => seg === "." || seg === "..");
        const isValidAbsoluteTarget =
          process.platform === "win32"
            ? /^[A-Za-z]:[\\/]/.test(rawTarget)
            : rawTarget.startsWith("/");
        const normalizedTarget = path.normalize(rawTarget);
        if (
          hasTraversal ||
          !isValidAbsoluteTarget ||
          !path.isAbsolute(normalizedTarget) ||
          !fs.existsSync(normalizedTarget)
        ) {
          errors.push(`Битая или относительная ссылка в ${rel(file)}:${idx + 1} -> ${rawTarget}`);
        }
      }
    });
  }
}

// 3. Проверка TS-правил: запрет прямого присваивания <var>.(s|L|A|D|P) = и запрет enum
function checkTypeScriptRules(): void {
  const tsFiles = [
    ...walkFiles(path.join(ROOT, "client", "src"), [".ts"]),
    ...walkFiles(path.join(ROOT, "server", "src"), [".ts"]),
    ...walkFiles(path.join(ROOT, "shared"), [".ts"]),
  ];

  const packedAssignRegex = /\b[A-Za-z_$][\w$]*\.(s|L|A|D|P)\s*=(?!=)\s*([^;]+)/;
  const allowedPackedRhsRegex =
    /^(null|undefined|patchLIDInS\(|patchFlagInS\(|mergePackedS\(|packL\(|packP\(|packD\(|patchMainNodeLIDInA\()/;
  const enumRegex = /^\s*(export\s+)?(const\s+)?enum\s+\w+/;

  for (const file of tsFiles) {
    const r = rel(file);
    const isTest = r.endsWith(".test.ts") || r.endsWith(".spec.ts");
    const isAllowedPacked = r === "shared/types/INodeDB.ts" || isTest;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);

    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;

      if (!isAllowedPacked) {
        const packedMatch = packedAssignRegex.exec(line);
        if (packedMatch && !allowedPackedRhsRegex.test(packedMatch[2].trim())) {
          errors.push(`Прямое присваивание упакованного поля в ${r}:${idx + 1}: ${trimmed}`);
        }
      }
      if (enumRegex.test(line)) {
        errors.push(`Запрещённый enum (erasableSyntaxOnly) в ${r}:${idx + 1}: ${trimmed}`);
      }
    });
  }
}

// 4. Проверка отсутствия устаревшего --reporter=basic в .agents/ и GEMINI.md
function checkDeprecatedFlags(): void {
  const files = [
    path.join(ROOT, "GEMINI.md"),
    ...walkFiles(path.join(ROOT, ".agents"), [".md"]),
  ].filter((p) => fs.existsSync(p));

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (line.includes("--reporter=basic") && !line.includes("never use")) {
        errors.push(`Устаревший флаг Vitest (--reporter=basic) в ${rel(file)}:${idx + 1}`);
      }
    });
  }
}

// 5. Проверка 1-в-1 соответствия файлов .agents/glossary/*.md записям в index.md
function checkGlossaryIndexSync(): void {
  const glossaryDir = path.join(ROOT, ".agents", "glossary");
  const indexPath = path.join(glossaryDir, "index.md");
  if (!fs.existsSync(glossaryDir) || !fs.existsSync(indexPath)) return;

  const indexContent = fs.readFileSync(indexPath, "utf8");
  const entries = fs
    .readdirSync(glossaryDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md") && e.name !== "index.md");

  for (const entry of entries) {
    if (!indexContent.includes(entry.name)) {
      errors.push(
        `Файл глоссария .agents/glossary/${entry.name} не зарегистрирован в .agents/glossary/index.md`,
      );
    }
  }
}

checkIgnoreSync();
checkMarkdownLinks();
checkTypeScriptRules();
checkDeprecatedFlags();
checkGlossaryIndexSync();

if (errors.length > 0) {
  console.error(`\n[check:rules] Найдено нарушений: ${errors.length}`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log("[check:rules] OK — все проверки правил агента и ссылок пройдены.");
