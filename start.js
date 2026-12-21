(async function init() {
  if(typeof qualify!=='function'||typeof plan!=='function'||typeof wrTimerView!=='function'||typeof scorePair!=='function'||typeof bindGroups!=='function'||typeof audioCardChanged!=='function'){
    document.getElementById('dashboard').textContent='升级资源未完整加载，已停止写入。请保持联网，关闭本页面后重新打开。'
    return
  }
  try {
    db = await openDB();
    dbOpenError = null;
  } catch (error) {
    db = null;
    dbOpenError = error;
  }

  const loaded = await loadState().catch(e=>{setFatalDataError('初始化停止：'+e.message);return false});
  selectedDate = todayStr();
  calendarCursor = new Date();
  if (!loaded) {
    renderFatalDataError();
    bindFatalRecoveryEvents();
    registerSW();
    return;
  }
  bindFatalRecoveryEvents();
  restoreCheckpoint();
  bindEvents();bindGroups();
  applyDraftToInputs('today');
  applyDraftToInputs('calendar');
  renderAll();
  switchTab('dashboard');
  registerSW();
})();

