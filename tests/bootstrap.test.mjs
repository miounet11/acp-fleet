import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { repoRoot } from "./helpers.mjs";

test("bootstrap enables the background service by default and supports --no-service", () => {
  const script = fs.readFileSync(path.join(repoRoot, "scripts", "bootstrap.sh"), "utf8");
  assert.match(script, /^RUN_SERVICE=1$/m);
  assert.match(script, /--no-service\) RUN_SERVICE=0/);
  assert.match(script, /--service\) RUN_SERVICE=1/);
  assert.match(script, /RUN_SERVICE" -eq 1 && "\$WANT_START_UI" -eq 0/);
  assert.match(script, /acp-fleet ui/);
  assert.match(script, /launchctl/);
  assert.match(script, /systemctl --user/);

  const help = execFileSync("bash", [path.join(repoRoot, "scripts", "bootstrap.sh"), "--help"], {
    encoding: "utf8",
  });
  assert.match(help, /--no-service/);
  assert.match(help, /--with-domain/);
  assert.match(help, /--no-open/);
  assert.match(help, /默认就会安装并启用后台面板服务/);
  assert.match(script, /acp-fleet service install --no-open|install_args\+=\(--no-open\)/);
  assert.match(script, /acp-fleet ui --no-open/);
  assert.match(script, /sudo acp-fleet domain install  # 开启 http:\/\/clavue 免端口直达/);
  assert.match(script, /WANT_WITH_DOMAIN/);
});
