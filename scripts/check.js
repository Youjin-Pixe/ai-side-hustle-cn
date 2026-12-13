#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const errors = [];
const warnings = [];
const notes = [];
const draft = process.env.ALLOW_DRAFT === '1';
const minPlaybooks = Number(process.env.MIN_PLAYBOOKS || 16);
const minSourcesPerPlaybook = Number(process.env.MIN_SOURCES || 5);
const freshnessDays = Number(process.env.FRESHNESS_DAYS || 90);
const today = process.env.CHECK_TODAY || new Date().toISOString().slice(0, 10);
const requiredSections = [
  '一句话说明',
  '需要的工具',
  '操作步骤',
  '成本与周期',
  '风险与边界',
  '收益说明',
  '来源与核实',
];
const todoComment = '<!-- ' + 'TODO' + ' -->';
const todoPattern = new RegExp('<!--\\s*' + 'TODO' + '\\b');
const placeholderToken = '[' + '占位' + ']';
const textExtensions = new Set(['.md', '.json', '.js']);
const urlPattern = /https?:\/\/[^\s<>"')\]}]+/g;

function rel(file) {
  return path.relative(ROOT, file).replaceAll(path.sep, '/');
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function fail(file, message) {
  errors.push(`${rel(file)}: ${message}`);
}

function warn(file, message) {
  warnings.push(`${rel(file)}: ${message}`);
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function frontmatter(file, text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) {
    fail(file, '缺少文件顶部 YAML frontmatter');
    return null;
  }
  return match[1];
}

function field(yaml, name) {
  const match = yaml.match(new RegExp(`^${name}:\\s*(.*)$`, 'm'));
  return match ? match[1].trim().replace(/^['"]|['"]$/g, '') : '';
}

function urlsIn(text) {
  return [...text.matchAll(urlPattern)].map((match) => match[0].replace(/[，。；、,.;:]+$/, ''));
}

function frontmatterSources(yaml) {
  return [...yaml.matchAll(/^\s*-\s*["']?(https?:\/\/[^"'\s]+)["']?\s*$/gm)].map((match) => match[1].replace(/[，。；、,.;:]+$/, ''));
}

function ageInDays(dateText) {
  const then = Date.parse(`${dateText}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(then) || Number.isNaN(now)) return null;
  return Math.round((now - then) / 86400000);
}

function checkFreshness(file, label, dateText) {
  const age = ageInDays(dateText);
  if (age === null) return;
  if (age < 0) {
    fail(file, `${label} ${dateText} 晚于检查日期 ${today}`);
    return;
  }
  if (age > freshnessDays) {
    warn(file, `${label} ${dateText} 距今 ${age} 天，超过 ${freshnessDays} 天阈值，请重新核实`);
  }
}

const oldestVerifiedDates = [];

const forbiddenStarterPatterns = [
  { pattern: /(月入|日入|年入|客单价|收益[^\n]{0,6}\d)/, label: '出现收益或客单价数字' },
  { pattern: /(保证(?!金)|保底|稳赚|必过审|包过)/, label: '出现保证类表述' },
  { pattern: /(刷单|刷量|刷好评|刷赞|虚假评价|虚假交易)/, label: '出现刷量作弊建议' },
  { pattern: /(盗图|搬运他人|侵权搬运|伪造凭证|伪造履历|伪造学历)/, label: '出现侵权或伪造建议' },
];

function hasHeading(text, name) {
  return new RegExp(`^##\\s*(?:[一二三四五六七八九十]+[、.．]\\s*)?${name}`, 'm').test(text);
}

function checkStarter(file) {
  const text = read(file);
  if (!/PLAYBOOK\.md/.test(text)) {
    fail(file, '未说明它是 PLAYBOOK.md 的配套起步物料');
  }
  for (const heading of ['事实表', 'AI 提示词模板']) {
    if (!hasHeading(text, heading)) fail(file, `缺少章节：${heading}`);
  }
  if (!/^##\s*(?:[一二三四五六七八九十]+[、.．]\s*)?.*(检查清单)/m.test(text)) {
    fail(file, '缺少发布或交付前检查清单章节');
  }
  if (!/\|[^\n]*\|/.test(text)) {
    fail(file, '缺少可复制的 Markdown 表格');
  }
  if (!/核实日期[：:]\s*\d{4}-\d{2}-\d{2}/.test(text)) {
    fail(file, '缺少“核实日期：YYYY-MM-DD”');
  }
  if (!/不新增参数|列出待补项/.test(text)) {
    fail(file, '提示词未约束“仅根据事实表起草、不新增参数”');
  }
  for (const { pattern, label } of forbiddenStarterPatterns) {
    const match = text.match(pattern);
    if (match) {
      const line = text.slice(0, match.index).split('\n').length;
      const context = text.split('\n')[line - 1];
      const trimmed = context.replace(/^\s*-\s*(\[[ xX]\])?\s*/, '').trim();
      const negated = /^(无|未|不)/.test(trimmed)
        || /(不得|禁止|不要|不能|不写|不伪造|不承诺|不建议|不使用|拒绝|避免|排除|未使用|不搬运|未搬运)/.test(context);
      if (!negated) fail(file, `第 ${line} 行${label}：${context.trim().slice(0, 60)}`);
    }
  }
  if (/<!--\s*TODO/.test(text) || text.includes(placeholderToken)) {
    fail(file, '仍有未完成的任务注释或空占位标记');
  }
}

function checkPlaybook(file) {
  const text = read(file);
  const yaml = frontmatter(file, text);
  if (!yaml) return;
  for (const key of ['name', 'platform', 'difficulty', 'cost', 'verified_date', 'sources']) {
    if (!field(yaml, key)) fail(file, `frontmatter 缺少 ${key}`);
  }
  const verifiedDate = field(yaml, 'verified_date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(verifiedDate)) {
    fail(file, 'verified_date 须为 YYYY-MM-DD');
  } else {
    oldestVerifiedDates.push({ file, date: verifiedDate });
    checkFreshness(file, 'verified_date', verifiedDate);
  }
  const fmSources = frontmatterSources(yaml);
  if (!fmSources.length) fail(file, 'sources 至少包含一个 http(s) URL 列表项');

  const positions = requiredSections.map((name) => {
    const index = text.indexOf(`## ${name}\n`);
    if (index < 0) fail(file, `缺少章节：${name}`);
    return index;
  });
  if (positions.every((index) => index >= 0)) {
    for (let i = 1; i < positions.length; i += 1) {
      if (positions[i] <= positions[i - 1]) fail(file, '章节顺序与模板不一致');
    }
  }

  const sourceIndex = text.indexOf('## 来源与核实\n');
  if (sourceIndex >= 0) {
    const sources = text.slice(sourceIndex);
    const bodyUrls = new Set(urlsIn(sources));
    if (!bodyUrls.size) fail(file, '来源与核实章节缺少 URL');
    if (!/核实日期[：:]\s*\d{4}-\d{2}-\d{2}/.test(sources)) {
      fail(file, '来源与核实章节缺少“核实日期：YYYY-MM-DD”');
    }
    const orphan = fmSources.filter((url) => !bodyUrls.has(url));
    orphan.forEach((url) => fail(file, `frontmatter 来源未在“来源与核实”章节列出：${url}`));
    const onlyInBody = [...bodyUrls].filter((url) => !fmSources.includes(url));
    onlyInBody.forEach((url) => warn(file, `正文来源未登记到 frontmatter：${url}`));
    if (bodyUrls.size < minSourcesPerPlaybook) {
      fail(file, `来源数量 ${bodyUrls.size} 条，少于下限 ${minSourcesPerPlaybook} 条`);
    }
  }

  if (!/本仓库不晒收益、不承诺回报/.test(text)) {
    fail(file, '收益说明缺少统一的“不晒收益、不承诺回报”表述');
  }
  if (!/tools\/(TOOLS\.md|tools\.json)/.test(text)) {
    fail(file, '未链接到 tools/TOOLS.md 或 tools/tools.json，无法与工具表交叉核对');
  }
  if (/<!--\s*TODO/.test(text) || text.includes(placeholderToken)) {
    fail(file, '正文仍有未完成的任务注释或空占位标记');
  }
}

function checkCase(file) {
  const text = read(file);
  const yaml = frontmatter(file, text);
  if (!yaml) return;
  for (const key of ['title', 'platform', 'event_date', 'verified_date', 'source_url', 'source_type']) {
    if (!field(yaml, key)) fail(file, `案例 frontmatter 缺少 ${key}`);
  }
  const verifiedDate = field(yaml, 'verified_date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(verifiedDate)) {
    fail(file, '案例 verified_date 须为 YYYY-MM-DD');
  } else {
    oldestVerifiedDates.push({ file, date: verifiedDate });
    checkFreshness(file, 'verified_date', verifiedDate);
  }
  if (!/^https?:\/\//.test(field(yaml, 'source_url'))) {
    fail(file, '案例 source_url 须为 http(s) URL');
  }
  for (const heading of ['来源', '时间与平台', '做法', '结果（原文表述）', '可复用经验', '局限与复核']) {
    if (!text.includes(`## ${heading}\n`)) fail(file, `案例缺少章节：${heading}`);
  }
  if (!/原文未披露收益数据/.test(text)) fail(file, '案例须明确原文是否披露收益数据');
}

function checkTools(file) {
  let data;
  try {
    data = JSON.parse(read(file));
  } catch (error) {
    fail(file, `JSON 解析失败：${error.message}`);
    return;
  }
  if (!Array.isArray(data.tools) || data.tools.length === 0) {
    fail(file, 'tools 必须是非空数组');
    return;
  }
  const required = ['id', 'name', 'purpose', 'pricing', 'free_quota', 'official_url', 'pricing_url', 'license', 'verified_date', 'sources'];
  const ids = new Set();
  const names = new Set();
  data.tools.forEach((tool, index) => {
    required.forEach((key) => {
      if (tool[key] === undefined || tool[key] === null || tool[key] === '') {
        fail(file, `tools[${index}] 缺少 ${key}`);
      }
    });
    if (ids.has(tool.id)) fail(file, `重复工具 id：${tool.id}`);
    ids.add(tool.id);
    if (tool.name) names.add(tool.name);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tool.verified_date || '')) {
      fail(file, `tools[${index}] verified_date 格式错误`);
    } else {
      oldestVerifiedDates.push({ file, date: tool.verified_date });
      checkFreshness(file, `tools[${index}] verified_date`, tool.verified_date);
    }
    for (const key of ['official_url', 'pricing_url']) {
      if (!/^https?:\/\//.test(tool[key] || '')) fail(file, `tools[${index}] ${key} 不是 URL`);
    }
    if (!Array.isArray(tool.sources) || !tool.sources.length || !tool.sources.every((url) => /^https?:\/\//.test(url))) {
      fail(file, `tools[${index}] sources 须为非空 URL 数组`);
    }
  });
  notes.push(`工具：${data.tools.length} 条`);
  return names;
}

function checkRelativeLinks(file) {
  const text = read(file);
  const linkPattern = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const match of text.matchAll(linkPattern)) {
    let target = match[1].trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    if (/^(https?:|mailto:|#|data:)/.test(target)) continue;
    target = target.split('#')[0].split('?')[0];
    if (!target) continue;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    if (!fs.existsSync(resolved)) fail(file, `相对链接目标不存在：${match[1]}`);
  }
}

const requiredRootFiles = ['LICENSE', 'DISCLAIMER.md', 'CONTRIBUTING.md', 'tools/tools.json', 'tools/TOOLS.md', 'cases/_TEMPLATE/CASE.md', 'playbooks/_TEMPLATE/PLAYBOOK.md', 'docs/assets/demo.gif', 'scripts/check.js', 'scripts/check-links.js', '.gitattributes'];
if (!draft) requiredRootFiles.push('README.md');
for (const name of requiredRootFiles) {
  const file = path.join(ROOT, name);
  if (!fs.existsSync(file)) errors.push(`${name}: 必需文件不存在`);
}

const playbookRoot = path.join(ROOT, 'playbooks');
const playbookDirs = fs.existsSync(playbookRoot)
  ? fs.readdirSync(playbookRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== '_TEMPLATE').map((entry) => entry.name).sort()
  : [];
const playbookFiles = [];
for (const dir of playbookDirs) {
  const file = path.join(playbookRoot, dir, 'PLAYBOOK.md');
  if (!fs.existsSync(file)) {
    if (!draft) errors.push(`playbooks/${dir}/PLAYBOOK.md: 平台目录缺少文件`);
  } else playbookFiles.push(file);
}
playbookFiles.forEach(checkPlaybook);
if (playbookFiles.length < minPlaybooks) errors.push(`playbooks: 正式链路 ${playbookFiles.length} 条，少于要求的 ${minPlaybooks} 条`);
notes.push(`正式 playbooks：${playbookFiles.length} 条`);

const starterFiles = playbookDirs
  .map((dir) => path.join(playbookRoot, dir, 'STARTER.md'))
  .filter((file) => fs.existsSync(file));
starterFiles.forEach(checkStarter);
notes.push(`起步物料：${starterFiles.length} 条`);

const toolsFile = path.join(ROOT, 'tools', 'tools.json');
if (fs.existsSync(toolsFile)) checkTools(toolsFile);

const caseRoot = path.join(ROOT, 'cases');
const caseDirs = fs.existsSync(caseRoot)
  ? fs.readdirSync(caseRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== '_TEMPLATE').map((entry) => entry.name).sort()
  : [];
for (const dir of caseDirs) {
  const file = path.join(caseRoot, dir, 'CASE.md');
  if (!fs.existsSync(file)) errors.push(`cases/${dir}/CASE.md: 案例目录缺少文件`);
  else checkCase(file);
}
if (caseDirs.length < 2) errors.push(`cases: 公开案例 ${caseDirs.length} 条，少于 2 条`);
notes.push(`公开案例：${caseDirs.length} 条`);

const gif = path.join(ROOT, 'docs', 'assets', 'demo.gif');
if (fs.existsSync(gif)) {
  const bytes = fs.readFileSync(gif);
  if (bytes.length < 100 || !['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) {
    fail(gif, '文件不是有效 GIF 头或内容过小');
  }
}

for (const file of walk(ROOT)) {
  if (file.includes(`${path.sep}.git${path.sep}`)) continue;
  if (!textExtensions.has(path.extname(file))) continue;
  if (draft && rel(file) === 'SKELETON.md') continue;
  const text = read(file);
  if (rel(file) !== 'scripts/check.js' && (text.includes(todoComment) || todoPattern.test(text))) fail(file, '仍有未完成的任务注释');
  if (rel(file) !== 'scripts/check.js' && text.includes(placeholderToken)) fail(file, '仍有空占位标记');
  if (path.extname(file) === '.md') checkRelativeLinks(file);
}

const readme = path.join(ROOT, 'README.md');
if (fs.existsSync(readme)) {
  const text = read(readme);
  const linked = new Set([...text.matchAll(/playbooks\/([a-z0-9-]+)\/PLAYBOOK\.md/g)].map((match) => match[1]));
  for (const dir of playbookDirs) if (!linked.has(dir)) fail(readme, `Playbooks 表缺少目录：${dir}`);
  for (const dir of linked) if (!playbookDirs.includes(dir)) fail(readme, `Playbooks 表指向未登记目录：${dir}`);
  if (linked.size !== playbookDirs.length) fail(readme, 'Playbooks 条目数与正式平台目录数不一致');
  for (const match of text.matchAll(/\[!\[[^\]]*\]\([^)]+\)\]\(([^)]+)\)/g)) {
    if (match[1].replace(/^\.\//, '') === 'README.md') {
      fail(readme, `徽章链接指向 README 自身，等于没有跳转：${match[1]}`);
    }
  }
  notes.push(`README 平台链接：${linked.size} 条`);
}

if (oldestVerifiedDates.length) {
  const oldest = oldestVerifiedDates.reduce((a, b) => (a.date <= b.date ? a : b));
  notes.push(`最旧核实日期：${oldest.date}（${rel(oldest.file)}）`);
}

if (warnings.length) {
  console.warn(`提示，共 ${warnings.length} 项（不阻断）：`);
  warnings.forEach((item) => console.warn(`- ${item}`));
}

if (errors.length) {
  console.error(`检查失败，共 ${errors.length} 项：`);
  errors.forEach((error) => console.error(`- ${error}`));
  process.exitCode = 1;
} else {
  console.log(`检查通过：${notes.join('；')}。`);
  console.log('范围：结构、五要素、来源 URL 与日期、来源清单一致性、来源数量下限、工具交叉引用、案例字段、GIF 头、相对链接和占位残留。外部 URL 的可访问性与“需人工复核”项仍须按文中说明人工检查。');
  console.log(`新鲜度阈值：${freshnessDays} 天；检查基准日期：${today}。运行 node scripts/check-links.js 可单独巡检外部链接。`);
}
