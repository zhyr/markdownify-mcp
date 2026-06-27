import fs from "fs";
import { execSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "../..");
const VENV_PYTHON = path.resolve(PROJECT_ROOT, ".venv/bin/python");
const REQUIREMENTS_TXT = path.resolve(PROJECT_ROOT, "requirements.txt");

export function checkMarkitdownPythonImport() {
  try {
    // 使用绝对路径检查 markitdown Python 包能否 import
    execSync(`"${VENV_PYTHON}" -c "import markitdown"`, { stdio: "ignore" });
    return true;
  } catch (e) {
    console.error(`[依赖检测] markitdown Python import 失败: ${e}`);
    return false;
  }
}

export function tryAutoInstallVenvAndDeps() {
  try {
    console.log("[依赖修复] 正在自动创建虚拟环境并安装依赖...");
    execSync(`python3 -m venv "${path.resolve(PROJECT_ROOT, ".venv")}"`, { stdio: "inherit" });
    execSync(`"${VENV_PYTHON}" -m pip install --upgrade pip`, { stdio: "inherit" });
    execSync(`"${VENV_PYTHON}" -m pip install -r "${REQUIREMENTS_TXT}"`, { stdio: "inherit" });
    return true;
  } catch (e) {
    console.error("[依赖修复] 自动安装依赖失败，请手动检查 .venv 和 requirements.txt", e);
    return false;
  }
}

export function ensurePythonDepsReady() {
  if (!checkMarkitdownPythonImport()) {
    if (!tryAutoInstallVenvAndDeps() || !checkMarkitdownPythonImport()) {
      throw new Error("Python依赖未就绪，markitdown 不可用，请人工检查 .venv 和 requirements.txt");
    }
  }
  console.log("[依赖检测] markitdown Python包可用，依赖就绪。");
}
