const urlsEl = document.getElementById('urls');
const formatEl = document.getElementById('format');
const convertBtn = document.getElementById('convert');
const statusCard = document.getElementById('statusCard');
const statusText = document.getElementById('statusText');
const badge = document.getElementById('badge');
const filesEl = document.getElementById('files');
const errorsEl = document.getElementById('errors');
const logEl = document.getElementById('log');
const timingsEl = document.getElementById('timings');

let pollTimer = null;
let activeJobId = null;

function setBadge(status) {
  badge.textContent = status;
  badge.className = `badge ${status || ''}`.trim();
}

function renderFiles(files) {
  filesEl.innerHTML = '';
  for (const f of files || []) {
    const row = document.createElement('div');
    row.className = 'file';
    const name = document.createElement('span');
    name.textContent = f.name;
    const link = document.createElement('a');
    link.href = f.url;
    link.textContent = 'Download';
    link.download = f.name;
    row.append(name, link);
    filesEl.appendChild(row);
  }
}

function renderTimings(timings) {
  timingsEl.innerHTML = '';
  if (!timings || !Object.keys(timings).length) return;
  const labels = {
    viewer_ready_s: 'Viewer ready',
    export_start_s: 'Export start',
    first_batch_s: 'First batch',
    merge_start_s: 'Merge start',
    saved_s: 'Saved',
    total_s: 'Total',
  };
  const order = ['viewer_ready_s', 'export_start_s', 'first_batch_s', 'merge_start_s', 'saved_s', 'total_s'];
  const table = document.createElement('div');
  table.className = 'timingGrid';
  for (const k of order) {
    if (!(k in timings)) continue;
    const row = document.createElement('div');
    row.className = 'timingRow';
    const label = document.createElement('span');
    label.textContent = labels[k] || k;
    const val = document.createElement('span');
    val.textContent = `${timings[k]}s`;
    row.append(label, val);
    table.appendChild(row);
  }
  if (table.children.length) timingsEl.appendChild(table);
}

function render(job) {
  statusCard.hidden = false;
  statusText.textContent = job.message || job.status;
  setBadge(job.status);
  renderFiles(job.files);
  errorsEl.textContent = (job.errors || []).filter(Boolean).join('\n');
  renderTimings(job.timings);
  logEl.textContent = (job.log || []).join('\n');
  logEl.scrollTop = logEl.scrollHeight;
}

async function poll(jobId) {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
  if (!res.ok) throw new Error(`Status check failed (${res.status})`);
  const job = await res.json();
  render(job);
  if (job.status === 'done' || job.status === 'failed') {
    clearInterval(pollTimer);
    pollTimer = null;
    convertBtn.disabled = false;
    activeJobId = null;
  }
}

convertBtn.addEventListener('click', async () => {
  const urls = urlsEl.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!urls.length) {
    statusCard.hidden = false;
    statusText.textContent = 'Enter at least one Scribd link.';
    setBadge('failed');
    errorsEl.textContent = '';
    filesEl.innerHTML = '';
    logEl.textContent = '';
    return;
  }

  convertBtn.disabled = true;
  errorsEl.textContent = '';
  filesEl.innerHTML = '';
  logEl.textContent = '';
  statusCard.hidden = false;
  statusText.textContent = 'Submitting...';
  setBadge('queued');

  try {
    const res = await fetch('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls, format: formatEl.value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
    activeJobId = data.id;
    render(data);
    clearInterval(pollTimer);
    pollTimer = setInterval(() => poll(activeJobId).catch(err => {
      errorsEl.textContent = String(err.message || err);
    }), 1500);
  } catch (err) {
    statusText.textContent = 'Could not start conversion.';
    setBadge('failed');
    errorsEl.textContent = String(err.message || err);
    convertBtn.disabled = false;
  }
});
