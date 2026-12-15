import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";

export const language = "JVM";
export const scripts = { typecheck: "./gradlew build", test: "./gradlew test" };
export const ignores = [".gradle/", ".kotlin/", "build/"];
export const gateSteps = [];

export function scaffoldFiles(level, sourceFile) {
  const load = path => sourceFile("templates/jvm/level-3/" + path);
  const paths = ["gradlew", "gradle/wrapper/LICENSE", "gradle/wrapper/NOTICE", "gradle/wrapper/gradle-wrapper.properties", "settings.gradle.kts", "build.gradle.kts"];
  const files = new Map(paths.map(path => [path, load(path)]));
  const jar = "gradle/wrapper/gradle-wrapper.jar";
  files.set(jar, Buffer.from(load(jar + ".b64"), "base64"));
  const test = "src/test/java/FactoryConfigTest.java";
  files.set(test, load(test).replace("{{citation}}", level >= 4 ? "@req REQ-BOOT-001 " : ""));
  files.set("docs/index.md", load("docs/index.md").replace("{{level}}", String(level)));
  return files;
}

// Mask literals and comments before checking syntax. Both languages support triple-quoted strings.
const literals = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;

export function sourceViolations(path, text) {
  const code = text.replace(literals, " ");
  const labels = [];
  if (/\bSystem\s*\.\s*out\s*\.\s*println\s*\(/.test(code)) labels.push("System.out.println");
  if (/\bprintStackTrace\s*\(/.test(code)) labels.push("printStackTrace");
  const publicObject = path.endsWith(".java") ? rawPublicObject(code) : kotlinPublicObject(code);
  if (publicObject) labels.push("Object in public API");
  return labels;
}

const kotlinModifiers = new Set(("private internal protected public final open abstract override lateinit const " +
  "external suspend inline infix operator tailrec data sealed inner value annotation enum companion").split(" "));

function kotlinPublicObject(code) {
  const tokens = code.match(/`[^`]*`|[\w$]+|[^\s]/g) ?? [];
  const frames = [true]; // Only public type bodies and the file itself expose declarations.
  let classBody = false;

  function visible(i) {
    while (kotlinModifiers.has(tokens[--i])) {
      if (["private", "internal", "protected"].includes(tokens[i])) return false;
    }
    return true;
  }
  function rawType(i) {
    if (tokens[i] !== ":") return false;
    const type = tokens[i + 1];
    if (type === "Any" || type === "Object") return true;
    if (type === "kotlin") return tokens[i + 2] === "." && tokens[i + 3] === "Any";
    return type === "java" && tokens.slice(i + 2, i + 6).join("") === ".lang.Object";
  }
  function property(i) {
    const afterName = i + 2;
    if (rawType(afterName)) return true;
    return tokens.slice(afterName, afterName + 3).join("") === "get()" && rawType(afterName + 3);
  }

  // Function parameter types are exposed. Constructor parameters expose only their val/var properties.
  function parameters(open, checkFunctions, checkProperties) {
    let depth = 1;
    for (let i = open + 1; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "(") depth++;
      if (token === ")" && --depth === 0) return { end: i, violation: false };
      if (depth !== 1) continue;
      if (checkFunctions && rawType(i)) return { end: i, violation: true };
      if (checkProperties && (token === "val" || token === "var") && visible(i) && property(i)) {
        return { end: i, violation: true };
      }
    }
    return { end: tokens.length, violation: false };
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "{") {
      frames.push(frames.at(-1) && classBody);
      classBody = false;
    } else if (token === "}") {
      frames.pop();
      classBody = false;
    } else if (frames.at(-1)) {
      if (["class", "interface", "object"].includes(token)) {
        classBody = visible(i);
      } else if (token === "(") {
        const params = parameters(i, false, classBody);
        if (params.violation) return true;
        i = params.end;
      } else if (token === "fun") {
        classBody = false;
        const open = tokens.indexOf("(", i + 1);
        if (open < 0) continue;
        const exposed = visible(i);
        const params = parameters(open, exposed, false);
        if (params.violation || (exposed && rawType(params.end + 1))) return true;
        i = params.end;
      } else if (token === "val" || token === "var") {
        classBody = false;
        if (visible(i) && property(i)) return true;
      }
    }
  }
  return false;
}

function rawPublicObject(code) {
  const contexts = [];
  let start = 0;
  for (const match of code.matchAll(/[{};]/g)) {
    const declaration = code.slice(start, match.index).trim();
    start = match.index + 1;
    const inInterface = contexts.at(-1) === "interface";
    const classDeclaration = /\b(class|record|interface|enum)\s+\w+/.exec(declaration);
    const exposedScope = !contexts.includes("block");
    if (exposedScope && !classDeclaration && (/\bpublic\b/.test(declaration) || (inInterface && !/\bprivate\b/.test(declaration)))) {
      // An initializer or method body does not form part of the API.
      if (/\bObject\b/.test(declaration.split("=")[0])) return true;
    }
    if (match[0] === "{") {
      const exposedType = classDeclaration && !/\b(private|protected)\b/.test(declaration);
      contexts.push(exposedType ? classDeclaration[1] : "block");
    }
    if (match[0] === "}") contexts.pop();
  }
  return false;
}

// Collect an adjacent group of comments and annotations, then check the declaration they decorate.
// Quoted strings in method bodies and class-level display names cannot create test evidence.
export function* citations(files) {
  for (const file of files) {
    if (!/\.(?:java|kt)$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    const token = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|@[\w.]+(?:[ \t]*\(\s*(?:"(?:\\.|[^"\\])*"|[^()"'])*\))?|\s+|[\w$]+|./gs;
    let annotations = [], comments = [];
    for (const match of text.matchAll(token)) {
      const value = match[0];
      if (/^\s/.test(value)) {
        if (/\n\s*\n/.test(value)) comments = [];
        continue;
      }
      if (/^\/[/\*]/.test(value)) {
        if (!text.slice(text.lastIndexOf("\n", match.index - 1) + 1, match.index).trim()) comments.push(value);
        continue;
      }
      if (value.startsWith("@")) {
        annotations.push(value);
        continue;
      }
      if (annotations.some(a => /^@(?:org\.junit\.jupiter\.api\.)?Test$/.test(a))
          && /^(?:(?:public|protected|internal|final|open|suspend|static|synchronized)\s+)*(?:void|fun)\s+(?:[\w$]+|`[^`]+`)\s*\(/.test(text.slice(match.index))) {
        const names = annotations.filter(a => /^@(?:org\.junit\.jupiter\.api\.)?DisplayName\s*\(/.test(a));
        yield [file, [...comments, ...names].join("\n")];
      }
      annotations = [];
      comments = [];
    }
  }
}

export function postEdit(root, absolutePath) {
  const path = relative(root, absolutePath).split(sep).join("/");
  if (path.startsWith("../") || !/\.(java|kt)$/.test(path)) return null;
  return { command: ["./gradlew", path.startsWith("src/test/") ? "testClasses" : "classes", "--console=plain"], cwd: root };
}
