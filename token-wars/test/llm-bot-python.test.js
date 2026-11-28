/**
 * Python LLM bot 示例（examples/llm-bot-python）
 *
 * 关注点：模型输出的解析与本地合法性校验和 Node 版一致；没有安装
 * python-socketio 时（CI 常见）`--selftest` 仍可运行。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'examples', 'llm-bot-python', 'llm_bot.py');

function pythonBin() {
  for (const bin of ['python', 'python3']) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'pipe' });
      return bin;
    } catch (_err) { /* try next */ }
  }
  return null;
}

const PY = pythonBin();

function runSelftest(extraArgs = []) {
  const out = execFileSync(PY, [...extraArgs, SCRIPT, '--selftest'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out.trim().split('\n').pop());
}

describe('examples/llm-bot-python', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');

  it('与 Node 版共享协议常量与超时预算', () => {
    expect(src).toContain('PROTOCOL_VERSION = 1');
    expect(src).toContain('DECISION_TIMEOUT_SECONDS = 0.42');
    expect(src).toContain('namespace=NS');
    expect(src).toContain('namespaces=[NS]');
    expect(src).toContain('bot:match_invite');
    expect(src).toContain('bot:state');
    expect(src).toContain('bot:action');
    expect(src).toContain('BOT_TOKEN');
    expect(src).toContain('tokensUsed');
  });

  it.skipIf(!PY)('--selftest 的解析与合法性校验全部通过', () => {
    const result = runSelftest();
    const failing = Object.entries(result).filter(([, ok]) => !ok).map(([k]) => k);
    expect(failing).toEqual([]);
  });

  it.skipIf(!PY)('未安装 python-socketio 时（python -S）仍能离线自检', () => {
    const result = runSelftest(['-S']);
    expect(result.parse_ok).toBe(true);
    expect(result.move_adjacent_ok).toBe(true);
    expect(result.attack_in_range_ok).toBe(true);
  });
});
