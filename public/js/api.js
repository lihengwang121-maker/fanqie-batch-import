export async function request(url, payload) {
  const options = payload === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };

  let response;
  try {
    response = await fetch(url, options);
  } catch (_) {
    throw new Error('无法连接本地服务（请确认启动窗口仍在运行）');
  }

  let data = null;
  try {
    data = await response.json();
  } catch (_) {
    // 非 JSON 响应按 HTTP 状态报错
  }

  if (!response.ok || !data || data.ok === false) {
    const error = new Error((data && data.error) || `请求失败（HTTP ${response.status}）`);
    error.data = data;
    throw error;
  }
  return data;
}
