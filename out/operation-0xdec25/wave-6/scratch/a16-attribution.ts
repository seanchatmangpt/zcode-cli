// A16 crash-sled attribution scratch (lease-adjacent scratch dir, deleted content-wise after use).
// Counts per test-declaration block on the meta gate's counting basis:
//   declarations = occurrences of /\btest\(/   expects = occurrences of /expect\(/
// Both match the gate's JS regex basis exactly (word boundary before `test(`).
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "test/operation-0xdec25-cybernetics.test.ts";
const src = readFileSync(file, "utf8");
const lines = src.split("\n");

// Find declaration starts: lines matching ^\s*test(" (real test blocks only).
const decls: { line: number; name: string }[] = [];
lines.forEach((l, i) => {
  const m = l.match(/^\s*test\("([^"]{0,70})/);
  if (m) decls.push({ line: i + 1, name: m[1] });
});

const countOcc = (s: string, re: RegExp) => (s.match(re) ?? []).length;

let totalDecls = 0;
let totalExpects = 0;
console.log("== per-block (declaration units / expect sites) ==");
for (let i = 0; i < decls.length; i++) {
  const start = decls[i].line - 1;
  const end = i + 1 < decls.length ? decls[i + 1].line - 1 : lines.length;
  const block = lines.slice(start, end).join("\n");
  const d = countOcc(block, /\btest\(/g);
  const e = countOcc(block, /expect\(/g);
  totalDecls += d;
  totalExpects += e;
  if (d !== 1 || e > 40 || decls[i].line > 11900) {
    console.log(`${decls[i].line}\t${d}/${e}\t${decls[i].name}`);
  }
}
// Preamble: everything before the first declaration.
const pre = lines.slice(0, decls.length ? decls[0].line - 1 : lines.length).join("\n");
const preD = countOcc(pre, /\btest\(/g);
const preE = countOcc(pre, /expect\(/g);
console.log(`preamble\t${preD}/${preE}`);
console.log(`TOTAL\t${totalDecls + preD}/${totalExpects + preE}`);
console.log(`file raw totals\t${countOcc(src, /\btest\(/g)}/${countOcc(src, /expect\(/g)}`);
