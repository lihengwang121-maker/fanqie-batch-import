'use strict';

/**
 * 作家后台地址与页面提示文案规则。平台改版时优先调整这里。
 */

const SITE_ORIGIN = 'https://fanqienovel.com';

const URLS = {
  writerHome: `${SITE_ORIGIN}/main/writer/book-manage`,
  chapterManage: (bookId) => `${SITE_ORIGIN}/main/writer/chapter-manage/${bookId}`,
  newChapter: (bookId) => `${SITE_ORIGIN}/main/writer/${bookId}/publish/?enter_from=newchapter_1`,
};

const NOTICE_PATTERNS = {
  quota: /(每日|当日|今日|本日|单日|今天|每月|本月|单月|月度)[^，。;；]{0,12}上限/,
  error: /失败|错误|异常|敏感|违规|驳回|无法|频繁|稍后再试|审核不通过|超出|超过|上限|不能|早于|已过期|不支持|重复/,
  editorValidation: /只支持阿拉伯数字|序号[^，。]{0,6}数字|至少[^，。]{0,4}\d|字数不足|不能为空|请输入(标题|正文|章节|内容)/,
  security: /验证码|安全验证|人机验证|滑块|操作过于频繁|操作频繁|账号异常|环境异常|登录已过期|请重新登录/,
};

const DISPLAY_STATUS_LABELS = {
  1: '已发布',
  10: '待发布',
  4: '审核中',
  7: '审核不通过',
  5: '已发布(修改审核中)',
};

module.exports = {
  SITE_ORIGIN,
  URLS,
  NOTICE_PATTERNS,
  DISPLAY_STATUS_LABELS,
};
