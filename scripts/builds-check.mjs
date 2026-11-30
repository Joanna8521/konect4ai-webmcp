#!/usr/bin/env node
/**
 * pnpm 10 預設不跑相依套件的 build script：install 時只印一行
 * 「Ignored build scripts: …」的黃字警告然後照樣成功，沒有人會看。
 * 真正會咬人的時候是換平台或進 Linux 容器：install 成功、沒有錯誤，
 * 執行時才發現東西不在。
 *
 * 這支把那行警告變成紅燈：掃過實際安裝的每一個套件，凡是宣告了
 * preinstall／install／postinstall 又沒有被明確放行或明確拒絕的，就失敗。
 *
 * 設定只放一個地方：package.json 的 pnpm.onlyBuiltDependencies（放行）
 * 與 pnpm.ignoredBuiltDependencies（明確拒絕，要寫理由在註解裡）。
 * pnpm-workspace.yaml 也能放同名設定，但兩邊都有就會開始漂移，
 * 所以這支看到那邊有同名的鍵也判紅。
 *
 * 失敗時一律 exit 1，包含「這支自己跑不起來」的情況：
 * 拿不到結果的時候預設答案不能是通過。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(p, "utf8");

/* ──────── 設定只認 package.json */
let pkg;
try {
  pkg = JSON.parse(read(join(repo, "package.json")));
} catch (e) {
  console.error(`讀不到 package.json：${e.message}\n這不是「沒問題」，是這道檢查本身壞了，不當成通過。`);
  process.exit(1);
}
const allowed = new Set(pkg.pnpm?.onlyBuiltDependencies ?? []);
const denied = new Set(pkg.pnpm?.ignoredBuiltDependencies ?? []);

/* ──────── 設定不准散在兩個檔案 */
const wsPath = join(repo, "pnpm-workspace.yaml");
let drift = [];
if (existsSync(wsPath)) {
  const ws = read(wsPath);
  for (const key of ["onlyBuiltDependencies", "ignoredBuiltDependencies"]) {
    if (new RegExp(`^\\s*${key}\\s*:`, "m").test(ws)) drift.push(key);
  }
}

/* ──────── 掃實際安裝的套件 */
const store = join(repo, "node_modules", ".pnpm");
if (!existsSync(store)) {
  console.error(
    "找不到 node_modules/.pnpm，無法判斷有哪些 build script 被擋。\n" +
      "這不是「沒問題」，是這道檢查本身壞了，不當成通過。先跑 pnpm install。",
  );
  process.exit(1);
}

const withScripts = new Map();
for (const dir of readdirSync(store)) {
  const nm = join(store, dir, "node_modules");
  if (!existsSync(nm)) continue;
  let tops;
  try {
    tops = readdirSync(nm);
  } catch {
    continue;
  }
  for (const top of tops) {
    const names = top.startsWith("@")
      ? (() => {
          try {
            return readdirSync(join(nm, top)).map((s) => `${top}/${s}`);
          } catch {
            return [];
          }
        })()
      : [top];
    for (const name of names) {
      const pj = join(nm, name, "package.json");
      if (!existsSync(pj)) continue;
      let meta;
      try {
        meta = JSON.parse(read(pj));
      } catch {
        continue;
      }
      const s = meta.scripts ?? {};
      const hooks = ["preinstall", "install", "postinstall"].filter((k) => s[k]);
      if (hooks.length && meta.name && !withScripts.has(meta.name)) {
        withScripts.set(meta.name, hooks);
      }
    }
  }
}

/* ──────── 判斷 */
const unlisted = [...withScripts].filter(([n]) => !allowed.has(n) && !denied.has(n));
const dead = [...allowed, ...denied].filter((n) => !withScripts.has(n));

console.log(`掃過 ${readdirSync(store).length} 個已安裝套件，其中 ${withScripts.size} 個宣告了 install 類 script。`);
if (allowed.size) console.log(`放行：${[...allowed].sort().join("、")}`);
if (denied.size) console.log(`明確拒絕：${[...denied].sort().join("、")}`);

if (dead.length) {
  console.log(`\n提醒：設定裡有 ${dead.length} 個套件在目前的相依樹裡找不到，可能是舊設定：${dead.sort().join("、")}`);
}

let bad = false;

if (drift.length) {
  console.error(
    `\npnpm-workspace.yaml 也有 ${drift.join(" 與 ")}。` +
      `\n同一件事設定在兩個檔案就會開始漂移，請只留 package.json 的 pnpm 欄位。`,
  );
  bad = true;
}

if (unlisted.length) {
  console.error(`\n有 ${unlisted.length} 個套件的 build script 會被 pnpm 安靜地擋掉：`);
  for (const [name, hooks] of unlisted.sort()) console.error(`  ${name}（${hooks.join("、")}）`);
  console.error(
    "\n每一個都要做決定，不能放著：真的需要就加進 package.json 的 pnpm.onlyBuiltDependencies，" +
      "\n確定不需要就加進 pnpm.ignoredBuiltDependencies 並在旁邊寫下理由。" +
      "\n原生模組要把所有會用到的平台都列出來，不要只列本機這台缺的那一個。" +
      "\n同一份 lockfile 會進 Linux 容器。",
  );
  bad = true;
}

if (bad) process.exit(1);
console.log("\n沒有被安靜擋掉的 build script。");
