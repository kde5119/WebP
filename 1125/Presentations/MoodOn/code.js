'use strict';

/* MoodOn — vanilla JavaScript + localStorage
   No login, server, or external JavaScript library is required. */

const STORAGE_KEY = 'moodon.entries.v1';
const BACKUP_VERSION = 1;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_CONTENT_LENGTH = 1000;
const MAX_KEYWORD_LENGTH = 16;
const MAX_CUSTOM_KEYWORDS = 5;
const MAX_KEYWORDS_PER_ENTRY = 15;
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

const WEATHER = {
  sunny:  { emoji: '☀️', label: '맑음' },
  partly: { emoji: '🌤️', label: '구름 조금' },
  cloudy: { emoji: '☁️', label: '흐림' },
  rainy:  { emoji: '🌧️', label: '비' },
  stormy: { emoji: '⛈️', label: '천둥' }
};
const SATISFACTION_LABELS = { 1: '조금 아쉬워요', 2: '아쉬운 하루', 3: '보통이에요', 4: '괜찮은 하루', 5: '아주 좋았어요' };
const KEYWORDS = ['행복', '설렘', '평온', '감사', '뿌듯', '피곤', '불안', '외로움', '속상함', '짜증'];
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const weatherOf = entry => (entry && has(WEATHER, entry.weather) ? WEATHER[entry.weather] : WEATHER.cloudy);

/* ---------- 날짜 유틸 ---------- */

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function todayKey() {
  return localDateKey(new Date());
}

function dateFromKey(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function isValidDateKey(key) {
  if (typeof key !== 'string' || !DATE_KEY_PATTERN.test(key)) return false;
  const date = dateFromKey(key);
  return localDateKey(date) === key && date.getFullYear() >= MIN_YEAR && date.getFullYear() <= MAX_YEAR;
}

function addDays(date, amount) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function monthStart(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function formatMonth(date) {
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월`;
}

function formatDate(dateOrKey, options = {}) {
  const date = typeof dateOrKey === 'string' ? dateFromKey(dateOrKey) : dateOrKey;
  return new Intl.DateTimeFormat('ko-KR', {
    month: 'long', day: 'numeric', weekday: 'short', ...options
  }).format(date);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

/* ---------- 기록 데이터 (검증 · 저장) ---------- */

function normalizeKeywords(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .filter(item => typeof item === 'string')
    .map(item => item.trim().replace(/\s+/g, ' ').slice(0, MAX_KEYWORD_LENGTH))
    .filter(item => item && !seen.has(item) && seen.add(item))
    .slice(0, MAX_KEYWORDS_PER_ENTRY);
}

/* 백업 파일처럼 신뢰할 수 없는 데이터를 앱이 쓰는 형태로 정리합니다. 쓸 수 없으면 null. */
function normalizeEntry(key, raw) {
  if (!isValidDateKey(key) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.weather !== 'string' || !has(WEATHER, raw.weather)) return null;
  const satisfaction = Number(raw.satisfaction);
  const updatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : null;
  return {
    date: key,
    weather: raw.weather,
    emotions: normalizeKeywords(raw.emotions),
    content: typeof raw.content === 'string' ? raw.content.trim().slice(0, MAX_CONTENT_LENGTH) : '',
    satisfaction: Number.isInteger(satisfaction) && satisfaction >= 1 && satisfaction <= 5 ? satisfaction : null,
    updatedAt
  };
}

function readEntries() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    console.error('MoodOn 기록을 읽지 못했습니다.', error);
    return {};
  }
}

let entries = readEntries();
let visibleMonth = monthStart(new Date());
let selectedDate = todayKey();
let currentPage = 'home';
let loadedDate = selectedDate;      // 기록 창에 지금 불러와 있는 날짜
let pickerMonth = visibleMonth;     // 기록 창 날짜 선택기가 보여주는 달
let selectedWeather = '';
let selectedKeywords = new Set();
let pendingImport = null;
let toastTimer = null;

function persistEntries() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch (error) {
    console.error('MoodOn 기록을 저장하지 못했습니다.', error);
    showToast('저장 공간이 부족하거나 브라우저 저장이 차단되어 있어요.');
    return false;
  }
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3200);
}

/* ---------- 캘린더 ---------- */

function startOfCalendarGrid(date) {
  const first = monthStart(date);
  const mondayOffset = (first.getDay() + 6) % 7;
  return addDays(first, -mondayOffset);
}

function getCalendarDates(date) {
  const start = startOfCalendarGrid(date);
  const daysInMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const mondayOffset = (monthStart(date).getDay() + 6) % 7;
  const cellCount = Math.ceil((mondayOffset + daysInMonth) / 7) * 7;
  return Array.from({ length: cellCount }, (_, index) => addDays(start, index));
}

function syncSelection() {
  [['#miniCalendar', '.mini-day'], ['#calendarGrid', '.day-cell']].forEach(([host, item]) => {
    $$(item, $(host)).forEach(button => button.classList.toggle('is-selected', button.dataset.date === selectedDate));
  });
}

/* 왼쪽 미니 캘린더: 기록이 있으면 기록 보기 화면, 없으면 기록 작성 창으로 이동합니다. */
function selectMiniDate(key, date) {
  selectedDate = key;
  if (date.getMonth() !== visibleMonth.getMonth() || date.getFullYear() !== visibleMonth.getFullYear()) {
    visibleMonth = monthStart(date);
  }
  if (entries[key]) {
    showPage('entry');
  } else {
    renderAll();
    openEntryDialog(key);
  }
}

function renderMiniCalendar() {
  $('#miniMonthTitle').textContent = formatMonth(visibleMonth);
  const todayStr = todayKey();
  const host = $('#miniCalendar');
  host.innerHTML = '';
  getCalendarDates(visibleMonth).forEach(date => {
    const key = localDateKey(date);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mini-day';
    button.dataset.date = key;
    button.textContent = date.getDate();
    button.setAttribute('aria-label', `${formatDate(date)}${entries[key] ? ', 기록 있음' : ''}`);
    if (date.getMonth() !== visibleMonth.getMonth()) button.classList.add('is-outside');
    if (key === todayStr) button.classList.add('is-today');
    if (key === selectedDate) button.classList.add('is-selected');
    if (entries[key]) button.classList.add('has-entry');
    button.addEventListener('click', () => selectMiniDate(key, date));
    host.append(button);
  });
}

function renderCalendar() {
  $('#calendarTitle').textContent = formatMonth(visibleMonth);
  const host = $('#calendarGrid');
  const todayStr = todayKey();
  host.innerHTML = '';

  getCalendarDates(visibleMonth).forEach(date => {
    const key = localDateKey(date);
    const entry = entries[key];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'day-cell';
    button.dataset.date = key;
    button.setAttribute('aria-label', `${formatDate(date)}${entry ? `, ${weatherOf(entry).label}` : ', 기록 없음'}`);
    if (date.getMonth() !== visibleMonth.getMonth()) button.classList.add('is-outside');
    if (key === todayStr) button.classList.add('is-today');
    if (key === selectedDate) button.classList.add('is-selected');

    const number = document.createElement('span');
    number.className = 'day-number';
    number.textContent = date.getDate();
    button.append(number);

    if (entry) {
      const weather = weatherOf(entry);
      const mood = document.createElement('span');
      mood.className = 'day-mood';
      const emoji = document.createElement('span');
      emoji.className = 'day-mood-emoji';
      emoji.textContent = weather.emoji;
      const label = document.createElement('span');
      label.className = 'day-mood-label';
      label.textContent = weather.label;
      mood.append(emoji, label);
      button.append(mood);

      if (Array.isArray(entry.emotions) && entry.emotions.length) {
        const keywords = document.createElement('span');
        keywords.className = 'day-keywords';
        keywords.textContent = entry.emotions.slice(0, 3).join(' · ');
        button.append(keywords);
      }
    } else {
      const hint = document.createElement('span');
      hint.className = 'day-empty-hint';
      hint.textContent = '+ 마음 기록하기';
      button.append(hint);
    }

    button.addEventListener('click', () => {
      selectedDate = key;
      syncSelection();
      openEntryDialog(key);
    });
    host.append(button);
  });
}

function renderAll() {
  renderMiniCalendar();
  renderCalendar();
  renderSummary();
  renderHome();
  renderEntryView();
}

/* 달만 이동합니다. 선택한 날짜는 그대로 두어 기록 보기 화면이 바뀌지 않게 합니다. */
function setVisibleMonth(offset) {
  visibleMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + offset, 1);
  renderAll();
}

/* ---------- 기록 작성 창 ---------- */

function setSelectedWeather(weather) {
  selectedWeather = weather;
  $$('.weather-option').forEach(button => {
    const isSelected = button.dataset.weather === weather;
    button.classList.toggle('is-selected', isSelected);
    button.setAttribute('aria-pressed', String(isSelected));
  });
  $('#weatherError').hidden = true;
}

function syncKeywordButtons() {
  $$('.keyword-option[data-keyword]').forEach(button => {
    const active = selectedKeywords.has(button.dataset.keyword);
    button.classList.toggle('is-selected', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function setOtherKeywordOpen(open) {
  const button = $('#otherKeywordButton');
  button.classList.toggle('is-selected', open);
  button.setAttribute('aria-pressed', String(open));
  $('#otherKeywordField').hidden = !open;
}

function parseCustomKeywords(text) {
  const seen = new Set();
  return String(text).split(/[,，、\n]/)
    .map(item => item.trim().replace(/\s+/g, ' ').slice(0, MAX_KEYWORD_LENGTH))
    .filter(item => item && !seen.has(item) && seen.add(item))
    .slice(0, MAX_CUSTOM_KEYWORDS);
}

function collectEmotions() {
  const list = [...selectedKeywords];
  if (!$('#otherKeywordField').hidden) list.push(...parseCustomKeywords($('#otherKeywordInput').value));
  return [...new Set(list)];
}

function setSatisfaction(value) {
  const next = value ? String(value) : '';
  $('#satisfaction').value = next;
  const text = $('#satisfactionValue');
  text.textContent = next ? `${next}점 · ${SATISFACTION_LABELS[next]}` : '선택하지 않음';
  text.classList.toggle('is-placeholder', !next);
  $$('.select-option').forEach(option => option.setAttribute('aria-selected', String(option.dataset.value === next)));
}

function buildSatisfactionMenu() {
  const options = [['', '선택하지 않음'], ...[1, 2, 3, 4, 5].map(n => [String(n), `${n}점 · ${SATISFACTION_LABELS[n]}`])];
  $('#satisfactionMenu').innerHTML = options.map(([value, label]) =>
    `<button class="select-option" type="button" role="option" data-value="${value}" aria-selected="false" tabindex="-1">${escapeHtml(label)}</button>`
  ).join('');
}

function resetEntryForm() {
  $('#entryForm').reset();
  selectedWeather = '';
  selectedKeywords = new Set();
  $$('.weather-option').forEach(button => {
    button.classList.remove('is-selected');
    button.setAttribute('aria-pressed', 'false');
  });
  syncKeywordButtons();
  setOtherKeywordOpen(false);
  $('#otherKeywordInput').value = '';
  $('#entryDate').value = '';
  setSatisfaction('');
  $('#charCount').textContent = '0';
  $('#weatherError').hidden = true;
  closePopups();
}

/* 날짜·제목·삭제 버튼·"이미 기록 있음" 안내를 현재 날짜에 맞게 갱신합니다. */
function refreshDialogState() {
  const key = $('#entryDate').value;
  if (!key) return;
  const editingExisting = key === loadedDate && Boolean(entries[key]);
  $('#dialogTitle').textContent = editingExisting
    ? '마음 기록 수정'
    : key === todayKey() ? '오늘의 마음 기록' : `${formatDate(key, { weekday: undefined })} 마음 기록`;
  $('#deleteEntryButton').hidden = !editingExisting;
  $('#dateNotice').hidden = !(entries[key] && key !== loadedDate);
  $('#dateButtonText').textContent = formatDate(key, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
}

function loadEntryIntoForm(dateKey) {
  const existing = entries[dateKey];
  loadedDate = dateKey;
  resetEntryForm();
  $('#entryDate').value = dateKey;
  pickerMonth = monthStart(dateFromKey(dateKey));
  $('#entryContent').value = existing?.content || '';
  $('#charCount').textContent = String((existing?.content || '').length);
  setSatisfaction(existing?.satisfaction);
  if (existing?.weather && has(WEATHER, existing.weather)) setSelectedWeather(existing.weather);

  const custom = [];
  (Array.isArray(existing?.emotions) ? existing.emotions : []).forEach(keyword => {
    if (KEYWORDS.includes(keyword)) selectedKeywords.add(keyword);
    else if (typeof keyword === 'string' && keyword.trim()) custom.push(keyword.trim());
  });
  syncKeywordButtons();
  if (custom.length) {
    $('#otherKeywordInput').value = custom.join(', ');
    setOtherKeywordOpen(true);
  }
  refreshDialogState();
}

function openEntryDialog(dateKey) {
  selectedDate = dateKey;
  loadEntryIntoForm(dateKey);
  $('#entryDialog').showModal();
}

function closeEntryDialog() {
  if ($('#entryDialog').open) $('#entryDialog').close();
}

function saveEntry(event) {
  event.preventDefault();
  const dateKey = $('#entryDate').value;
  if (!isValidDateKey(dateKey)) {
    showToast('기록 날짜를 선택해 주세요.');
    return;
  }
  if (!selectedWeather) {
    $('#weatherError').hidden = false;
    $('#weatherOptions').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  if (entries[dateKey] && dateKey !== loadedDate) {
    const ok = window.confirm(`${formatDate(dateKey, { year: 'numeric' })}에는 이미 기록이 있어요. 지금 내용으로 덮어쓸까요?`);
    if (!ok) return;
  }

  const satisfactionValue = $('#satisfaction').value;
  const record = {
    date: dateKey,
    weather: selectedWeather,
    emotions: collectEmotions(),
    content: $('#entryContent').value.trim().slice(0, MAX_CONTENT_LENGTH),
    satisfaction: satisfactionValue ? Number(satisfactionValue) : null,
    updatedAt: new Date().toISOString()
  };

  const previous = entries[dateKey];
  entries[dateKey] = record;
  if (!persistEntries()) {
    if (previous) entries[dateKey] = previous;
    else delete entries[dateKey];
    return;
  }

  selectedDate = dateKey;
  visibleMonth = monthStart(dateFromKey(dateKey));
  closeEntryDialog();
  renderAll();
  showToast(dateKey === todayKey() ? '오늘의 마음을 기록했어요.' : '마음을 기록했어요.');
}

function deleteEntry(dateKey, { closeDialog = false } = {}) {
  if (!entries[dateKey]) return;
  const confirmed = window.confirm('이 날짜의 마음 기록을 삭제할까요? 삭제한 기록은 복구할 수 없어요.');
  if (!confirmed) return;
  const oldEntry = entries[dateKey];
  delete entries[dateKey];
  if (!persistEntries()) {
    entries[dateKey] = oldEntry;
    return;
  }
  if (closeDialog) closeEntryDialog();
  renderAll();   // 보고 있던 기록이 사라지면 renderEntryView가 캘린더로 돌려보냅니다.
  showToast('마음 기록을 삭제했어요.');
}

/* ---------- 날짜 선택기 · 드롭다운 (직접 만든 스타일 컴포넌트) ---------- */

function renderDatePicker() {
  $('#pickerTitle').textContent = formatMonth(pickerMonth);
  const grid = $('#pickerGrid');
  const selected = $('#entryDate').value;
  const todayStr = todayKey();
  grid.innerHTML = '';
  getCalendarDates(pickerMonth).forEach(date => {
    const key = localDateKey(date);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mini-day';
    button.dataset.date = key;
    button.textContent = date.getDate();
    button.disabled = !isValidDateKey(key);
    button.setAttribute('aria-label', formatDate(date, { year: 'numeric' }));
    button.setAttribute('aria-pressed', String(key === selected));
    if (date.getMonth() !== pickerMonth.getMonth()) button.classList.add('is-outside');
    if (key === todayStr) button.classList.add('is-today');
    if (key === selected) button.classList.add('is-selected');
    if (entries[key]) button.classList.add('has-entry');
    button.addEventListener('click', () => pickDate(key));
    grid.append(button);
  });
}

function shiftPickerMonth(offset) {
  const next = new Date(pickerMonth.getFullYear(), pickerMonth.getMonth() + offset, 1);
  if (next.getFullYear() < MIN_YEAR || next.getFullYear() > MAX_YEAR) return;
  pickerMonth = next;
  renderDatePicker();
}

function openDatePicker() {
  closeSelect();
  const key = $('#entryDate').value || todayKey();
  pickerMonth = monthStart(dateFromKey(key));
  renderDatePicker();
  $('#datePopover').hidden = false;
  $('#dateButton').setAttribute('aria-expanded', 'true');
  ($('.mini-day.is-selected', $('#pickerGrid')) || $('.mini-day', $('#pickerGrid'))).focus();
}

function closeDatePicker(returnFocus = false) {
  if ($('#datePopover').hidden) return;
  $('#datePopover').hidden = true;
  $('#dateButton').setAttribute('aria-expanded', 'false');
  if (returnFocus) $('#dateButton').focus();
}

function pickDate(key) {
  if (!isValidDateKey(key)) return;
  $('#entryDate').value = key;
  refreshDialogState();
  closeDatePicker(true);
}

function openSelect() {
  closeDatePicker();
  $('#satisfactionMenu').hidden = false;
  $('#satisfactionButton').setAttribute('aria-expanded', 'true');
  ($('.select-option[aria-selected="true"]', $('#satisfactionMenu')) || $('.select-option', $('#satisfactionMenu'))).focus();
}

function closeSelect(returnFocus = false) {
  if ($('#satisfactionMenu').hidden) return;
  $('#satisfactionMenu').hidden = true;
  $('#satisfactionButton').setAttribute('aria-expanded', 'false');
  if (returnFocus) $('#satisfactionButton').focus();
}

function closePopups(returnFocus = false) {
  closeDatePicker(returnFocus);
  closeSelect(returnFocus);
}

function onSelectKeydown(event) {
  const options = $$('.select-option', $('#satisfactionMenu'));
  const open = !$('#satisfactionMenu').hidden;
  if (event.key === 'Escape' && open) {
    event.preventDefault();
    event.stopPropagation();
    closeSelect(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(event.key)) return;
  if (!open) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openSelect();
    }
    return;
  }
  if (event.key === 'Tab') { closeSelect(); return; }
  event.preventDefault();
  const index = options.indexOf(document.activeElement);
  let next = index;
  if (event.key === 'ArrowDown') next = Math.min(options.length - 1, index + 1);
  if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
  if (event.key === 'Home') next = 0;
  if (event.key === 'End') next = options.length - 1;
  options[next]?.focus();
}

/* ---------- 요약 · 홈 ---------- */

function entriesForVisibleMonth() {
  const prefix = `${visibleMonth.getFullYear()}-${String(visibleMonth.getMonth() + 1).padStart(2, '0')}-`;
  return Object.values(entries)
    .filter(entry => entry && typeof entry.date === 'string' && entry.date.startsWith(prefix))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function renderSummary() {
  const monthEntries = entriesForVisibleMonth();
  const total = monthEntries.length;
  const topMoodKey = Object.entries(WEATHER).map(([key, value]) => ({ key, ...value, count: monthEntries.filter(entry => entry.weather === key).length }))
    .sort((a, b) => b.count - a.count)[0];
  const ratings = monthEntries.map(entry => Number(entry.satisfaction)).filter(value => Number.isFinite(value) && value >= 1 && value <= 5);
  const average = ratings.length ? (ratings.reduce((sum, value) => sum + value, 0) / ratings.length).toFixed(1) : '—';

  $('#summaryTitle').textContent = `${formatMonth(visibleMonth)} 마음 리포트`;
  $('#summarySubtitle').textContent = total ? `${total}일의 기록을 모아 이번 달 마음을 돌아봐요.` : '기록이 쌓이면 나의 마음 흐름이 보여요.';

  const stats = [
    { label: '기록한 날', value: total, unit: '일', foot: '이번 달 남긴 마음' },
    { label: '가장 많았던 날씨', value: total ? topMoodKey.emoji : '—', unit: total ? topMoodKey.label : '', foot: total ? `${topMoodKey.count}회 기록` : '아직 기록이 없어요' },
    { label: '평균 만족도', value: average, unit: ratings.length ? '/ 5점' : '', foot: ratings.length ? `${ratings.length}일의 만족도 기준` : '만족도를 기록해 보세요' }
  ];
  $('#statsGrid').innerHTML = stats.map(stat => `
    <article class="stat-card">
      <span class="stat-label">${escapeHtml(stat.label)}</span>
      <div class="stat-value">${escapeHtml(String(stat.value))}<small>${escapeHtml(stat.unit)}</small></div>
      <div class="stat-footnote">${escapeHtml(stat.foot)}</div>
    </article>`).join('');

  const distribution = $('#moodDistribution');
  if (!total) {
    distribution.innerHTML = '<p class="empty-report">아직 기록이 없어요.<br />캘린더에서 오늘의 마음을 첫 번째로 남겨보세요.</p>';
  } else {
    distribution.innerHTML = Object.entries(WEATHER).map(([key, value]) => {
      const count = monthEntries.filter(entry => entry.weather === key).length;
      const percent = Math.round((count / total) * 100);
      return `<div class="mood-bar-row">
        <span class="mood-bar-name">${value.emoji} ${value.label}</span>
        <span class="mood-bar-track"><span class="mood-bar-fill" style="display:block;width:${percent}%"></span></span>
        <span class="mood-bar-value">${percent}%</span>
      </div>`;
    }).join('');
  }

  const counts = new Map();
  monthEntries.forEach(entry => (Array.isArray(entry.emotions) ? entry.emotions : []).forEach(keyword => counts.set(keyword, (counts.get(keyword) || 0) + 1)));
  const sortedKeywords = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  $('#keywordCloud').innerHTML = sortedKeywords.length
    ? sortedKeywords.map(([keyword, count]) => `<span class="keyword-pill">${escapeHtml(keyword)}<strong>${count}</strong></span>`).join('')
    : '<p class="empty-report">감정 키워드를 선택하면<br />자주 만난 감정을 보여드릴게요.</p>';

  const recent = monthEntries.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
  $('#recentList').innerHTML = recent.length
    ? recent.map(entry => {
      const weather = weatherOf(entry);
      const title = entry.emotions?.length ? entry.emotions.slice(0, 2).join(' · ') : weather.label;
      const description = entry.content || '짧은 마음 기록을 남겼어요.';
      return `<button class="recent-item" type="button" data-open-date="${escapeHtml(entry.date)}">
        <span class="recent-emoji">${weather.emoji}</span>
        <span class="recent-copy"><strong>${escapeHtml(formatDate(entry.date))} · ${escapeHtml(title)}</strong><span>${escapeHtml(description)}</span></span>
      </button>`;
    }).join('')
    : '<p class="empty-report">아직 이번 달 기록이 없어요.</p>';

  $$('[data-open-date]', $('#recentList')).forEach(button => {
    button.addEventListener('click', () => {
      const key = button.dataset.openDate;
      visibleMonth = monthStart(dateFromKey(key));
      selectedDate = key;
      showPage('calendar');
      openEntryDialog(key);
    });
  });
}

function renderHome() {
  const todayStr = todayKey();
  const todayEntry = entries[todayStr];
  const monthPrefix = todayStr.slice(0, 7);
  const monthEntries = Object.values(entries).filter(entry => entry?.date?.startsWith(monthPrefix));
  const allEntries = Object.values(entries).filter(entry => entry && typeof entry.date === 'string').sort((a, b) => b.date.localeCompare(a.date));
  $('#homeTodayDate').textContent = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());

  const todayHost = $('#homeTodayContent');
  todayHost.innerHTML = '';
  if (todayEntry) {
    const weather = weatherOf(todayEntry);
    const mood = document.createElement('div');
    mood.className = 'home-saved-mood';
    mood.innerHTML = `<span class="home-saved-emoji">${weather.emoji}</span><div><strong>${weather.label}</strong><span>${escapeHtml((todayEntry.emotions || []).join(' · ') || '오늘의 마음을 기록했어요')}</span></div>`;
    const note = document.createElement('p');
    note.className = 'home-saved-note';
    note.textContent = todayEntry.content || '오늘의 마음을 기록했어요. 작은 기록도 충분히 소중해요.';
    todayHost.append(mood, note);
    $('#homeRecordButton').textContent = '오늘 기록 수정하기 →';
  } else {
    const empty = document.createElement('div');
    empty.className = 'home-empty-mood';
    empty.innerHTML = '<span aria-hidden="true">🌱</span><strong>아직 오늘의 마음을 기록하지 않았어요.</strong><p>지금의 기분을 날씨 하나로 가볍게 남겨볼까요?</p>';
    todayHost.append(empty);
    $('#homeRecordButton').textContent = '오늘의 마음 기록하기 →';
  }

  $('#homeMonthCount').textContent = `${monthEntries.length}일`;
  const moodCounts = Object.entries(WEATHER).map(([key, value]) => ({ ...value, count: monthEntries.filter(entry => entry.weather === key).length })).sort((a, b) => b.count - a.count);
  $('#homeTopMood').textContent = moodCounts[0]?.count ? `${moodCounts[0].emoji} ${moodCounts[0].label}` : '아직 기록 전';
  $('#homeLastDate').textContent = allEntries[0]?.date ? formatDate(allEntries[0].date, { year: 'numeric' }) : '-';

  const recentHost = $('#homeRecentList');
  recentHost.innerHTML = '';
  if (!allEntries.length) {
    const empty = document.createElement('div');
    empty.className = 'home-no-recent';
    empty.textContent = '첫 번째 마음 기록을 남기면 이곳에서 다시 만날 수 있어요.';
    recentHost.append(empty);
    return;
  }
  allEntries.slice(0, 3).forEach(entry => {
    const weather = weatherOf(entry);
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'home-recent-item';
    item.innerHTML = `<span class="home-recent-emoji">${weather.emoji}</span><span class="home-recent-copy"><strong>${formatDate(entry.date, { month: 'long', day: 'numeric' })} · ${weather.label}</strong><span>${escapeHtml(entry.content || (entry.emotions || []).join(' · ') || '짧은 마음 기록')}</span></span><span class="home-recent-arrow">↗</span>`;
    item.addEventListener('click', () => {
      visibleMonth = monthStart(dateFromKey(entry.date));
      selectedDate = entry.date;
      showPage('calendar');
      openEntryDialog(entry.date);
    });
    recentHost.append(item);
  });
}

/* ---------- 기록 보기 화면 (우측 화면 전체) ---------- */

function renderEntryView() {
  if (currentPage !== 'entry') return;
  const entry = entries[selectedDate];
  if (!entry) {
    showPage('calendar');
    return;
  }
  const weather = weatherOf(entry);
  const emotions = Array.isArray(entry.emotions) ? entry.emotions : [];
  const score = Number(entry.satisfaction);
  const hasScore = Number.isInteger(score) && score >= 1 && score <= 5;
  const isToday = entry.date === todayKey();

  $('#entryViewTitle').textContent = formatDate(entry.date, { weekday: 'long' });
  $('#entryViewSubtitle').textContent = `${dateFromKey(entry.date).getFullYear()}년 · ${isToday ? '오늘 남긴 마음 기록' : '마음 기록'}`;

  const dots = Array.from({ length: 5 }, (_, index) => `<span class="satisfaction-dot${hasScore && index < score ? ' is-filled' : ''}"></span>`).join('');
  const updated = entry.updatedAt && !Number.isNaN(Date.parse(entry.updatedAt))
    ? new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.updatedAt))
    : '';

  $('#entryViewBody').innerHTML = `
    <section class="entry-hero">
      <div class="entry-hero-emoji" aria-hidden="true">${weather.emoji}</div>
      <div class="entry-hero-copy">
        <p class="eyebrow">MOOD WEATHER</p>
        <strong>${escapeHtml(weather.label)}</strong>
        <span>${escapeHtml(formatDate(entry.date, { year: 'numeric', weekday: 'long' }))}</span>
      </div>
    </section>
    <div class="entry-view-grid">
      <section class="entry-view-card">
        <p class="eyebrow">FEELINGS</p>
        <h3>오늘의 감정 키워드</h3>
        ${emotions.length
          ? `<div class="entry-keywords">${emotions.map(keyword => `<span class="keyword-pill">${escapeHtml(keyword)}</span>`).join('')}</div>`
          : '<p class="entry-empty">선택한 감정 키워드가 없어요.</p>'}
      </section>
      <section class="entry-view-card">
        <p class="eyebrow">SATISFACTION</p>
        <h3>하루 만족도</h3>
        ${hasScore
          ? `<div class="entry-score"><strong>${score}<small>/ 5점</small></strong><span>${escapeHtml(SATISFACTION_LABELS[score])}</span></div><div class="satisfaction-dots" aria-hidden="true">${dots}</div>`
          : '<p class="entry-empty">만족도를 기록하지 않았어요.</p>'}
      </section>
    </div>
    <section class="entry-view-card entry-note-card">
      <p class="eyebrow">A SCENE OF THE DAY</p>
      <h3>오늘의 한 장면</h3>
      ${entry.content
        ? `<p class="entry-note">${escapeHtml(entry.content)}</p>`
        : '<p class="entry-empty">남겨둔 한 장면이 없어요.</p>'}
    </section>
    ${updated ? `<p class="entry-meta">마지막 수정 · ${escapeHtml(updated)}</p>` : ''}`;

  const keys = Object.keys(entries).filter(isValidDateKey).sort();
  $('#entryPrevButton').disabled = !keys.some(key => key < selectedDate);
  $('#entryNextButton').disabled = !keys.some(key => key > selectedDate);
}

function stepEntry(direction) {
  const keys = Object.keys(entries).filter(isValidDateKey).sort();
  const target = direction < 0 ? keys.filter(key => key < selectedDate).pop() : keys.find(key => key > selectedDate);
  if (!target) return;
  selectedDate = target;
  visibleMonth = monthStart(dateFromKey(target));
  renderAll();
}

/* ---------- 페이지 전환 ---------- */

function showPage(pageName) {
  currentPage = pageName;
  const pages = {
    home: $('#homePage'),
    calendar: $('#calendarPage'),
    entry: $('#entryPage'),
    summary: $('#summaryPage'),
    settings: $('#settingsPage')
  };
  Object.entries(pages).forEach(([name, page]) => {
    const active = name === pageName;
    page.hidden = !active;
    page.classList.toggle('is-visible', active);
  });
  const navTarget = pageName === 'entry' ? 'calendar' : pageName;   // 기록 보기는 Calendar 메뉴 아래의 화면
  $$('.nav-link').forEach(button => button.classList.toggle('is-active', button.dataset.nav === navTarget));
  renderAll();
  $('.main-content').scrollTop = 0;
  // 모바일에서는 사이드바 아래에 본문이 이어지므로, 기록 보기 화면이 보이도록 스크롤합니다.
  if (pageName === 'entry' && window.matchMedia('(max-width: 760px)').matches) {
    $('.main-content').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

/* ---------- 백업 · 복원 · 삭제 ---------- */

function downloadBackup() {
  if (!Object.keys(entries).length) {
    showToast('백업할 기록이 아직 없어요.');
    return;
  }
  const payload = {
    app: 'MoodOn',
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    entries
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `moodon-backup-${todayKey()}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  showToast('기록 백업 파일을 만들었어요.');
}

function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error('JSON 형식이 올바르지 않아요. MoodOn에서 내려받은 백업 파일인지 확인해 주세요.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('MoodOn 백업 파일 형식이 아니에요.');
  if (data.app !== undefined && data.app !== 'MoodOn') throw new Error('MoodOn에서 만든 백업 파일이 아니에요.');
  if (Number(data.version) > BACKUP_VERSION) throw new Error('더 새로운 버전의 백업 파일이라 불러올 수 없어요.');

  const hasWrapper = data.entries && typeof data.entries === 'object' && !Array.isArray(data.entries);
  if (data.app !== undefined && !hasWrapper) throw new Error('백업 파일에 기록 데이터가 없어요.');
  const source = hasWrapper ? data.entries : data;   // 기록만 담긴 JSON도 허용합니다.

  const valid = {};
  let skipped = 0;
  Object.entries(source).forEach(([key, raw]) => {
    const entry = normalizeEntry(key, raw);
    if (entry) valid[key] = entry;
    else skipped += 1;
  });
  return { entries: valid, skipped, exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '' };
}

async function handleImportFile(file) {
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) {
    showToast('파일이 너무 커요. 5MB 이하의 백업 파일을 선택해 주세요.');
    return;
  }
  try {
    const parsed = parseBackup(await file.text());
    if (!Object.keys(parsed.entries).length) {
      showToast('불러올 수 있는 기록이 없어요. 백업 파일이 맞는지 확인해 주세요.');
      return;
    }
    pendingImport = parsed;
    openImportDialog(parsed);
  } catch (error) {
    showToast(error.message || '백업 파일을 읽지 못했어요.');
  }
}

function openImportDialog(parsed) {
  const keys = Object.keys(parsed.entries);
  const overlap = keys.filter(key => entries[key]).length;
  const lines = [`백업 파일에서 ${keys.length}일의 기록을 찾았어요.`];
  if (parsed.exportedAt && !Number.isNaN(Date.parse(parsed.exportedAt))) {
    lines.push(`백업한 날: ${new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long' }).format(new Date(parsed.exportedAt))}`);
  }
  lines.push(overlap ? `지금 저장된 기록과 날짜가 겹치는 날이 ${overlap}일 있어요.` : '지금 저장된 기록과 겹치는 날짜는 없어요.');
  if (parsed.skipped) lines.push(`형식이 맞지 않는 ${parsed.skipped}개는 제외했어요.`);
  $('#importSummary').innerHTML = lines.map(line => `<span>${escapeHtml(line)}</span>`).join('');
  $('input[name="importMode"][value="merge"]', $('#importForm')).checked = true;
  updateImportSubmitLabel();
  $('#importDialog').showModal();
}

function updateImportSubmitLabel() {
  const mode = $('input[name="importMode"]:checked', $('#importForm')).value;
  $('#importSubmitButton').textContent = mode === 'replace' ? '교체하고 불러오기' : '합쳐서 불러오기';
}

function applyImport(event) {
  event.preventDefault();
  if (!pendingImport) return;
  const mode = $('input[name="importMode"]:checked', $('#importForm')).value;
  const incomingEntries = Object.entries(pendingImport.entries);
  if (mode === 'replace' && Object.keys(entries).length &&
      !window.confirm('지금 저장된 기록이 모두 사라지고 백업 파일의 기록만 남아요. 계속할까요?')) return;

  const previous = entries;
  const timeOf = entry => Date.parse(entry?.updatedAt) || 0;
  let added = 0;
  let updated = 0;
  let kept = 0;
  let next;
  if (mode === 'replace') {
    next = Object.fromEntries(incomingEntries);
    added = incomingEntries.length;
  } else {
    next = { ...entries };
    incomingEntries.forEach(([key, incoming]) => {
      if (!next[key]) { next[key] = incoming; added += 1; }
      else if (timeOf(incoming) >= timeOf(next[key])) { next[key] = incoming; updated += 1; }
      else kept += 1;
    });
  }

  entries = next;
  if (!persistEntries()) {
    entries = previous;
    return;
  }
  pendingImport = null;
  $('#importDialog').close();
  renderAll();
  showToast(mode === 'replace'
    ? `백업 파일의 기록 ${added}일로 교체했어요.`
    : `기록을 불러왔어요. 새로 ${added}일${updated ? `, 갱신 ${updated}일` : ''}${kept ? `, 현재 기록 유지 ${kept}일` : ''}`);
}

function clearAllEntries() {
  if (!Object.keys(entries).length) {
    showToast('삭제할 기록이 아직 없어요.');
    return;
  }
  const confirmed = window.confirm('저장된 마음 기록을 모두 삭제할까요? 삭제한 기록은 복구할 수 없어요. 먼저 백업하는 것을 권장해요.');
  if (!confirmed) return;
  const previous = entries;
  entries = {};
  if (!persistEntries()) {
    entries = previous;
    return;
  }
  renderAll();
  showToast('모든 기록을 삭제했어요.');
}

/* ---------- 이벤트 연결 ---------- */

/* 입력창에서 글을 드래그하다가 바깥에서 마우스를 놓아도 창이 닫히지 않도록, 누른 곳과 뗀 곳이 모두 배경일 때만 닫습니다. */
function bindBackdropClose(dialog) {
  let pressedOnBackdrop = false;
  dialog.addEventListener('pointerdown', event => { pressedOnBackdrop = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (event.target === dialog && pressedOnBackdrop) dialog.close();
    pressedOnBackdrop = false;
  });
}

function bindEvents() {
  $$('[data-nav]').forEach(button => button.addEventListener('click', event => {
    event.preventDefault();
    showPage(button.dataset.nav);
  }));

  $('#addEntryButton').addEventListener('click', () => openEntryDialog(todayKey()));
  $('#homeRecordButton').addEventListener('click', () => openEntryDialog(todayKey()));
  $('#prevMonth').addEventListener('click', () => setVisibleMonth(-1));
  $('#nextMonth').addEventListener('click', () => setVisibleMonth(1));
  $('#miniPrevMonth').addEventListener('click', () => setVisibleMonth(-1));
  $('#miniNextMonth').addEventListener('click', () => setVisibleMonth(1));
  $('#summaryPrevMonth').addEventListener('click', () => setVisibleMonth(-1));
  $('#summaryNextMonth').addEventListener('click', () => setVisibleMonth(1));
  $('#goTodayButton').addEventListener('click', () => {
    visibleMonth = monthStart(new Date());
    selectedDate = todayKey();
    renderAll();
  });

  /* 기록 보기 화면 */
  $('#entryBackButton').addEventListener('click', () => showPage('calendar'));
  $('#entryEditButton').addEventListener('click', () => openEntryDialog(selectedDate));
  $('#entryDeleteButton').addEventListener('click', () => deleteEntry(selectedDate));
  $('#entryPrevButton').addEventListener('click', () => stepEntry(-1));
  $('#entryNextButton').addEventListener('click', () => stepEntry(1));

  /* 기록 작성 창 */
  $('#weatherOptions').addEventListener('click', event => {
    const button = event.target.closest('[data-weather]');
    if (button) setSelectedWeather(button.dataset.weather);
  });
  $('#keywordOptions').addEventListener('click', event => {
    if (event.target.closest('[data-other]')) {
      const open = $('#otherKeywordField').hidden;
      setOtherKeywordOpen(open);
      if (open) $('#otherKeywordInput').focus();
      return;
    }
    const button = event.target.closest('[data-keyword]');
    if (!button) return;
    const keyword = button.dataset.keyword;
    if (selectedKeywords.has(keyword)) selectedKeywords.delete(keyword);
    else selectedKeywords.add(keyword);
    syncKeywordButtons();
  });
  $('#otherKeywordInput').addEventListener('keydown', event => {
    if (event.key === 'Enter') event.preventDefault();   // Enter로 폼이 저장되지 않게 합니다.
  });

  $('#dateButton').addEventListener('click', () => ($('#datePopover').hidden ? openDatePicker() : closeDatePicker()));
  $('#pickerPrev').addEventListener('click', () => shiftPickerMonth(-1));
  $('#pickerNext').addEventListener('click', () => shiftPickerMonth(1));
  $('#pickerToday').addEventListener('click', () => pickDate(todayKey()));
  $('#dateField').addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('#datePopover').hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeDatePicker(true);
    }
  });
  $('#loadExistingButton').addEventListener('click', () => loadEntryIntoForm($('#entryDate').value));

  $('#satisfactionButton').addEventListener('click', () => ($('#satisfactionMenu').hidden ? openSelect() : closeSelect()));
  $('#satisfactionMenu').addEventListener('click', event => {
    const option = event.target.closest('.select-option');
    if (!option) return;
    setSatisfaction(option.dataset.value);
    closeSelect(true);
  });
  $('#satisfactionSelect').addEventListener('keydown', onSelectKeydown);

  const entryDialog = $('#entryDialog');
  entryDialog.addEventListener('pointerdown', event => {
    if (!event.target.closest('#dateField')) closeDatePicker();
    if (!event.target.closest('#satisfactionSelect')) closeSelect();
  });
  entryDialog.addEventListener('cancel', event => {
    if (!$('#datePopover').hidden || !$('#satisfactionMenu').hidden) {   // Esc는 열린 목록만 먼저 닫습니다.
      event.preventDefault();
      closePopups(true);
    }
  });
  entryDialog.addEventListener('close', () => closePopups());
  bindBackdropClose(entryDialog);

  $('#entryContent').addEventListener('input', event => {
    $('#charCount').textContent = String(event.target.value.length);
  });
  $('#entryForm').addEventListener('submit', saveEntry);
  $('#deleteEntryButton').addEventListener('click', () => deleteEntry(loadedDate, { closeDialog: true }));
  $('#closeDialogButton').addEventListener('click', closeEntryDialog);
  $('#cancelDialogButton').addEventListener('click', closeEntryDialog);

  /* 백업 · 복원 */
  $('#saveMonthButton').addEventListener('click', downloadBackup);
  $('#exportButton').addEventListener('click', downloadBackup);
  $('#importButton').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';   // 같은 파일을 다시 골라도 동작하도록 초기화
    await handleImportFile(file);
  });
  $('#importForm').addEventListener('submit', applyImport);
  $('#importForm').addEventListener('change', updateImportSubmitLabel);
  $('#cancelImportButton').addEventListener('click', () => $('#importDialog').close());
  $('#cancelImportFooter').addEventListener('click', () => $('#importDialog').close());
  $('#importDialog').addEventListener('close', () => { pendingImport = null; });
  bindBackdropClose($('#importDialog'));
  $('#clearDataButton').addEventListener('click', clearAllEntries);

  /* 다른 탭에서 기록이 바뀌면 이 탭에도 반영해, 오래된 데이터로 덮어쓰는 일을 막습니다. */
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    entries = readEntries();
    renderAll();
  });
}

function init() {
  buildSatisfactionMenu();
  setSatisfaction('');
  bindEvents();
  showPage('home');
}

init();
