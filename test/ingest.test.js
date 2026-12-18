'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const text = require('../src/shared/text');
const encoding = require('../src/ingest/encoding');
const tokens = require('../src/ingest/tokens');
const { readChapterFolder } = require('../src/ingest/chapter-files');
const { splitSingleBook } = require('../src/ingest/single-book');
const { ensureUniqueTitles, validateChapterList } = require('../src/ingest/catalog');

test('chineseToInt 中文数字', () => {
  assert.equal(text.chineseToInt('十'), 10);
  assert.equal(text.chineseToInt('十六'), 16);
  assert.equal(text.chineseToInt('二十'), 20);
  assert.equal(text.chineseToInt('二十三'), 23);
  assert.equal(text.chineseToInt('一百'), 100);
  assert.equal(text.chineseToInt('一百零五'), 105);
  assert.equal(text.chineseToInt('一百二十三'), 123);
  assert.equal(text.chineseToInt('两百'), 200);
  assert.equal(text.chineseToInt('一千零一十'), 1010);
  assert.equal(text.chineseToInt('两千零五'), 2005);
  assert.equal(text.chineseToInt('一万零三'), 10003);
  assert.equal(text.chineseToInt('abc'), 0);
});

test('decodeText 编码识别', () => {
  const gbk = Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2]);
  const fromGbk = encoding.decodeText(gbk);
  assert.equal(fromGbk.text, '第一章');
  assert.equal(fromGbk.encoding, 'gb18030');

  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('第一章', 'utf8')]);
  assert.equal(encoding.decodeText(utf8Bom).text, '第一章');

  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('第一章', 'utf16le')]);
  assert.equal(encoding.decodeText(utf16).text, '第一章');
  assert.equal(encoding.decodeText(Buffer.from('第一章', 'utf8')).text, '第一章');
});

test('parseFileStem 文件名提取', () => {
  assert.deepEqual(tokens.parseFileStem('001_新的旅程'), { num: 1, title: '新的旅程' });
  assert.deepEqual(tokens.parseFileStem('第27章_重新开始'), { num: 27, title: '重新开始' });
  assert.deepEqual(tokens.parseFileStem('第十六章 发布会'), { num: 16, title: '发布会' });
  assert.deepEqual(tokens.parseFileStem('chapter-027 出发'), { num: 27, title: '出发' });
  assert.deepEqual(tokens.parseFileStem('第 3 章 出发'), { num: 3, title: '出发' });
  assert.deepEqual(tokens.parseFileStem('2023年的夏天'), { num: null, title: '2023年的夏天' });
  assert.deepEqual(tokens.parseFileStem('第001章'), { num: 1, title: '' });
  assert.deepEqual(tokens.parseFileStem('番外一 他们的后来'), { num: null, title: '番外一 他们的后来' });
});

function pickHeading(heading) {
  return heading ? { num: heading.num, title: heading.title } : null;
}

test('readChapterHeading / readSpecialHeading 标题行识别', () => {
  assert.deepEqual(
    pickHeading(tokens.readChapterHeading('第27章 重新开始')),
    { num: 27, title: '重新开始' },
  );
  assert.deepEqual(
    pickHeading(tokens.readChapterHeading('第十六章 发布会')),
    { num: 16, title: '发布会' },
  );
  assert.deepEqual(
    pickHeading(tokens.readChapterHeading('Chapter 3 - Hello World')),
    { num: 3, title: 'Hello World' },
  );
  assert.deepEqual(pickHeading(tokens.readChapterHeading('第1章')), { num: 1, title: '' });
  // 正文句子不应误判
  assert.equal(tokens.readChapterHeading('第一章写得很长的一个句子。'), null);
  assert.equal(tokens.readChapterHeading('第一章 出发吧！少年'), null);
  // 特殊标题
  assert.equal(tokens.readSpecialHeading('楔子').title, '楔子');
  assert.equal(tokens.readSpecialHeading('番外一 后来').title, '番外一 后来');
  assert.equal(tokens.readSpecialHeading('番外篇 甜蜜'), null);
});

test('splitSingleBook 整本切章', () => {
  const source = [
    '书名：测试',
    '作者：某人',
    '',
    '第一章 初见',
    '　　这是第一章的正文第一段。',
    '　　第二段。',
    '',
    '第二章 重逢',
    '“第二章 这句是对话不是标题”她说。',
    '继续正文。',
    '',
    '第三章',
    '',
    '第3章之后还有正文？',
    '第四章 结局',
    '最后一段正文。',
  ].join('\n');
  const { chapters, warnings } = splitSingleBook(source, { sourceName: 'book.txt' });
  assert.equal(chapters.length, 4);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].text, /未归入任何章节/);
  assert.equal(chapters[0].num, 1);
  assert.equal(chapters[0].title, '初见');
  assert.match(chapters[0].content, /这是第一章的正文第一段/);
  assert.equal(chapters[1].num, 2);
  assert.equal(chapters[1].title, '重逢');
  assert.match(chapters[1].content, /“第二章 这句是对话不是标题”/);
  assert.equal(chapters[2].num, 3);
  assert.equal(chapters[2].title, '未命名章节');
  assert.match(chapters[2].content, /第3章之后还有正文/);
  assert.equal(chapters[3].num, 4);
  assert.equal(chapters[3].title, '结局');
  assert.equal(chapters[3].content, '最后一段正文。');
});

test('splitSingleBook 无标题时报错', () => {
  assert.throws(() => splitSingleBook('只有正文，没有章节标题。'), /没有在文本中识别到/);
});

test('readChapterFolder 文件夹解析、排序、去重', () => {
  const files = [
    { path: '书/第10章 终局.txt', name: '第10章 终局.txt', text: '第10章 终局\n第十章正文。' },
    { path: '书/第2章 风波.txt', name: '第2章 风波.txt', text: '第二章正文。', encoding: 'gb18030' },
    { path: '书/第一章 起航.txt', name: '第一章 起航.txt', text: '# 第一章 起航\n　　起航正文。' },
    { path: '书/番外一 后来.txt', name: '番外一 后来.txt', text: '番外正文。' },
    { path: '书/说明.md', name: '说明.md', text: '# 说明\n**加粗** 与 [链接](http://x) 和 ![图](a.png)\n- 列表项\n' },
    { path: '书/._第一章 起航.txt', name: '._第一章 起航.txt', text: 'garbage' },
    { path: '书/cover.jpg', name: 'cover.jpg', text: 'x' },
  ];
  const { chapters, warnings } = readChapterFolder(files);
  const nums = chapters.map((chapter) => chapter.num);
  assert.deepEqual(nums.slice(0, 3), [1, 2, 10]);
  assert.equal(chapters[0].title, '起航');
  assert.equal(chapters[0].content, '　　起航正文。');
  assert.equal(chapters[1].title, '风波');
  assert.equal(chapters[2].title, '终局');
  assert.equal(chapters[2].content, '第十章正文。');
  assert.equal(chapters[3].title, '番外一 后来');

  const markdownChapter = chapters.find((chapter) => chapter.source.endsWith('说明.md'));
  assert.ok(markdownChapter);
  assert.ok(!markdownChapter.content.includes('**'));
  assert.ok(!markdownChapter.content.includes('http://x'));
  assert.ok(markdownChapter.content.includes('加粗'));
  assert.ok(markdownChapter.content.includes('列表项'));
  assert.ok(warnings.some((warning) => /已忽略/.test(warning.text)));
  chapters.forEach((chapter, index) => assert.equal(chapter.index, index));
});

test('readChapterFolder 子目录按目录分组', () => {
  const files = [
    { path: '书/第二卷/001_甲.txt', text: '甲' },
    { path: '书/第一卷/002_乙.txt', text: '乙' },
    { path: '书/第一卷/001_甲.txt', text: '甲' },
    { path: '书/第一卷/010_丙.txt', text: '丙' },
  ];
  const { chapters } = readChapterFolder(files);
  assert.deepEqual(chapters.map((chapter) => chapter.content), ['甲', '乙', '丙', '甲']);
  assert.deepEqual(chapters.map((chapter) => chapter.source), [
    '书/第一卷/001_甲.txt',
    '书/第一卷/002_乙.txt',
    '书/第一卷/010_丙.txt',
    '书/第二卷/001_甲.txt',
  ]);
});

test('ensureUniqueTitles 重复标题加后缀', () => {
  const chapters = [
    { index: 0, num: 33, title: '选择' },
    { index: 1, num: 34, title: '选择' },
    { index: 2, num: 35, title: '普通' },
    { index: 3, num: null, title: '无号' },
    { index: 4, num: null, title: '无号' },
  ];
  const changed = ensureUniqueTitles(chapters);
  assert.equal(chapters[0].title, '选择（33）');
  assert.equal(chapters[1].title, '选择（34）');
  assert.equal(chapters[2].title, '普通');
  assert.equal(chapters[3].title, '无号（1）');
  assert.equal(chapters[4].title, '无号（2）');
  assert.equal(changed.length, 4);
});

test('validateChapterList 校验', () => {
  const chapters = [
    { index: 0, num: 1, title: '短', content: '太短了', chars: 3, issues: [] },
    { index: 1, num: 1, title: '这是一个足够长的标题', content: 'x'.repeat(1200), chars: 1200, issues: [] },
    { index: 2, num: null, title: '这是一个足够长的标题', content: 'x'.repeat(1200), chars: 1200, issues: [] },
  ];
  const result = validateChapterList(chapters);
  assert.ok(result.warnings > 0);
  const codes = chapters.map((chapter) => chapter.issues.map((issue) => issue.code));
  assert.ok(codes[0].includes('short'));
  assert.ok(codes[0].includes('title_short'));
  assert.ok(codes[1].includes('dup_num'));
  assert.ok(codes[1].includes('dup_title'));
  assert.ok(codes[2].includes('no_num'));
  assert.ok(codes[2].includes('dup_title'));
});

test('countBodyChars 与 normalizeBody', () => {
  assert.equal(text.countBodyChars('　　你好，\n世界！ '), 6);
  assert.equal(
    text.normalizeBody('  第一段。  \n\n\n　　第二段。\r\n\r\n第三段。'),
    '  第一段。\n　　第二段。\n第三段。',
  );
});

test('卷号识别：卷前缀 / 卷标题行 / 文件名', () => {
  assert.deepEqual(tokens.readVolumePrefix('第一卷 风起云涌'), { label: '第一卷', num: 1, rest: '风起云涌' });
  assert.deepEqual(tokens.readVolumePrefix('第2卷_第3章_标题'), { label: '第2卷', num: 2, rest: '第3章_标题' });
  assert.deepEqual(tokens.readVolumePrefix('卷一 001_起航'), { label: '卷一', num: 1, rest: '001_起航' });
  assert.equal(tokens.readVolumePrefix('第一次见面'), null);

  const heading = tokens.readChapterHeading('第二卷 第5章 重逢');
  assert.equal(heading.num, 5);
  assert.equal(heading.title, '重逢');
  assert.equal(heading.volume, '第二卷');
  assert.equal(tokens.readChapterHeading('第5章 重逢').volume, undefined);

  const volumeHeading = tokens.readVolumeHeading('第一卷 风起云涌');
  assert.equal(volumeHeading.label, '第一卷');
  assert.equal(volumeHeading.num, 1);
  assert.equal(volumeHeading.title, '风起云涌');
  assert.equal(tokens.readVolumeHeading('第一卷 第1章 标题'), null);
  assert.equal(tokens.readVolumeHeading('第二卷').label, '第二卷');
  assert.equal(tokens.readVolumeHeading('第一次见面就说完了'), null);

  assert.deepEqual(
    tokens.parseFileStem('第二卷 第3章 出发'),
    { num: 3, title: '出发', volume: '第二卷', volumeNum: 2 },
  );
  assert.deepEqual(
    tokens.parseFileStem('卷一 001_起航'),
    { num: 1, title: '起航', volume: '卷一', volumeNum: 1 },
  );
  assert.deepEqual(tokens.parseFileStem('001_普通文件'), { num: 1, title: '普通文件' });
  assert.equal(tokens.removeChapterPrefix('第二卷 第5章 重逢'), '重逢');
});

test('splitSingleBook 分卷标题行与分卷章号', () => {
  const source = [
    '第一卷 风起云涌',
    '第一章 初见',
    '正文一。',
    '第二章 重逢',
    '正文二。',
    '第二卷 新的旅程',
    '第一章 再出发',
    '正文三。',
    '第二卷 第3章 终局',
    '正文四。',
  ].join('\n');
  const { chapters } = splitSingleBook(source, { sourceName: 'book.txt' });
  assert.equal(chapters.length, 4);
  assert.deepEqual(chapters.map((chapter) => chapter.volume), ['第一卷', '第一卷', '第二卷', '第二卷']);
  assert.deepEqual(chapters.map((chapter) => chapter.num), [1, 2, 1, 3]);
  assert.deepEqual(chapters.map((chapter) => chapter.title), ['初见', '重逢', '再出发', '终局']);
  assert.equal(chapters[1].content, '正文二。');
  assert.equal(chapters[0].content, '正文一。');
  validateChapterList(chapters);
  for (const chapter of chapters) {
    assert.ok(
      !(chapter.issues || []).some((issue) => issue.code === 'dup_num'),
      `unexpected dup_num on ${chapter.volume} ${chapter.num}`,
    );
  }
});

test('readChapterFolder 卷文件夹与卷前缀排序', () => {
  const files = [
    { path: '书/第二卷/001_乙.txt', name: '001_乙.txt', text: '乙' },
    { path: '书/第二卷/002_丙.txt', name: '002_丙.txt', text: '丙' },
    { path: '书/第一卷/001_甲.txt', name: '001_甲.txt', text: '甲' },
    { path: '书/番外.txt', name: '番外.txt', text: '番外内容' },
  ];
  const { chapters } = readChapterFolder(files);
  assert.deepEqual(chapters.map((chapter) => chapter.volume), [null, '第一卷', '第二卷', '第二卷']);
  assert.deepEqual(chapters.map((chapter) => chapter.title), ['番外', '甲', '乙', '丙']);

  const prefixedFiles = [
    { path: '书/第二卷 第1章 丙.txt', text: '第二卷 第1章 丙\n正文丙' },
    { path: '书/第一卷 第2章 乙.txt', text: '第一卷 第2章 乙\n正文乙' },
    { path: '书/第一卷 第10章 丁.txt', text: '第一卷 第10章 丁\n正文丁' },
    { path: '书/第一卷 第1章 甲.txt', text: '第一卷 第1章 甲\n正文甲' },
  ];
  const prefixed = readChapterFolder(prefixedFiles);
  assert.deepEqual(
    prefixed.chapters.map((chapter) => `${chapter.volume}|${chapter.num}|${chapter.title}`),
    ['第一卷|1|甲', '第一卷|2|乙', '第一卷|10|丁', '第二卷|1|丙'],
  );
  assert.deepEqual(prefixed.chapters.map((chapter) => chapter.content), ['正文甲', '正文乙', '正文丁', '正文丙']);

  const headingVolume = readChapterFolder([
    { path: '书/001_甲.txt', text: '第二卷 第1章 甲\n正文' },
  ]);
  assert.equal(headingVolume.chapters[0].volume, '第二卷');
  assert.equal(headingVolume.chapters[0].num, 1);
  assert.equal(headingVolume.chapters[0].title, '甲');
  assert.equal(headingVolume.chapters[0].content, '正文');
});
