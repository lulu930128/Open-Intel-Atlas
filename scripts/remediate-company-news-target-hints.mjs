import { writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { backup } from "node:sqlite";
import { openAtlasStore } from "../src/atlasStore.js";
import { planCompanyNewsRemediation, applyCompanyNewsRemediation } from "../src/entities/remediateCompanyNews.js";

const args = process.argv.slice(2);
const value = key => args[args.indexOf(key) + 1];
if (!args.includes("--db") || !args.includes("--report")) throw new Error("Required: --db PATH --report PATH [--apply --backup PATH]");
const apply = args.includes("--apply");
const dbPath = resolve(value("--db"));
const reportPath = resolve(value("--report"));
if (existsSync(reportPath)) throw new Error("Refusing to overwrite existing report");
if (apply && (!args.includes("--backup") || existsSync(resolve(value("--backup"))))) throw new Error("Apply requires a new --backup path");
const store = openAtlasStore(dbPath, { readOnly: !apply });
try {
  const plan = planCompanyNewsRemediation(store);
  if (apply) await backup(store.db, resolve(value("--backup")));
  // Preserve exact before/after evidence before attempting any repair.
  writeFileSync(reportPath, JSON.stringify({ db_path: dbPath, apply, plan }, null, 2), { flag: "wx" });
  const result = apply ? applyCompanyNewsRemediation(store, plan) : null;
  console.log(JSON.stringify({ apply, scanned: plan.scanned, changed: plan.changes.length, result, report: reportPath }));
} finally { store.close(); }
