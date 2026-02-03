const listEl = document.getElementById('list');
const form = document.getElementById('form');
const triggerInput = document.getElementById('trigger');
const textInput = document.getElementById('text');
const errorEl = document.getElementById('error');
const searchInput = document.getElementById('search');
const formTitle = document.getElementById('formTitle');
const clearBtn = document.getElementById('clear');
const exportBtn = document.getElementById('export');
const importBtn = document.getElementById('import');
const importInput = document.getElementById('importFile');

let templates = [];
let editingId = null;

function loadTemplates() {
  chrome.storage.local.get({ templates: [] }, (data) => {
    templates = Array.isArray(data.templates) ? data.templates : [];
    renderList();
  });
}

function saveTemplates(next) {
  templates = next;
  chrome.storage.local.set({ templates }, () => {
    renderList();
  });
}

function renderList() {
  const query = searchInput.value.trim().toLowerCase();
  const filtered = templates.filter((t) => {
    if (!query) return true;
    return t.trigger.toLowerCase().includes(query) || t.text.toLowerCase().includes(query);
  });

  listEl.innerHTML = '';

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No hay templates todavía.';
    listEl.appendChild(empty);
    return;
  }

  filtered
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .forEach((item) => {
      const card = document.createElement('div');
      card.className = 'card';

      const title = document.createElement('strong');
      title.textContent = item.trigger;

      const body = document.createElement('p');
      body.textContent = item.text;

      const actions = document.createElement('div');
      actions.className = 'card-actions';

      const editBtn = document.createElement('button');
      editBtn.className = 'small';
      editBtn.textContent = 'Editar';
      editBtn.addEventListener('click', () => startEdit(item));

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'small danger';
      deleteBtn.textContent = 'Borrar';
      deleteBtn.addEventListener('click', () => removeTemplate(item.id));

      actions.append(editBtn, deleteBtn);
      card.append(title, body, actions);
      listEl.appendChild(card);
    });
}

function startEdit(item) {
  editingId = item.id;
  triggerInput.value = item.trigger;
  textInput.value = item.text;
  formTitle.textContent = 'Editar template';
  triggerInput.focus();
}

function resetForm() {
  editingId = null;
  formTitle.textContent = 'Crear template';
  form.reset();
  errorEl.hidden = true;
}

function validate(trigger, text) {
  if (!trigger || !text) return 'Completa ambos campos.';
  if (/\s/.test(trigger)) return 'El atajo no puede tener espacios.';

  const normalized = trigger.toLowerCase();
  const exists = templates.find(
    (t) => t.id !== editingId && t.trigger.toLowerCase() === normalized
  );
  if (exists) return 'Ya existe ese atajo.';

  return null;
}

function upsertTemplate(trigger, text) {
  const now = Date.now();
  if (editingId) {
    const updated = templates.map((t) =>
      t.id === editingId ? { ...t, trigger, text, updatedAt: now } : t
    );
    saveTemplates(updated);
    resetForm();
    return;
  }

  const newItem = {
    id: `tpl_${now}_${Math.random().toString(16).slice(2)}`,
    trigger,
    text,
    createdAt: now,
    updatedAt: now
  };
  saveTemplates([newItem, ...templates]);
  resetForm();
}

function removeTemplate(id) {
  const next = templates.filter((t) => t.id !== id);
  saveTemplates(next);
  if (editingId === id) resetForm();
}

function parseImportData(payload) {
  const raw = Array.isArray(payload) ? payload : payload?.templates;
  if (!Array.isArray(raw)) throw new Error('Formato inválido. Se esperaba un array.');
  const cleaned = raw
    .filter((item) => item && typeof item.trigger === 'string' && typeof item.text === 'string')
    .map((item) => ({
      id: item.id,
      trigger: item.trigger.trim(),
      text: item.text.trim(),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    }))
    .filter((item) => item.trigger && item.text);
  if (!cleaned.length) throw new Error('No se encontraron templates válidos.');
  return cleaned;
}

function mergeImportedTemplates(imported) {
  const now = Date.now();
  const byTrigger = new Map();
  templates.forEach((item) => {
    byTrigger.set(item.trigger.toLowerCase(), item);
  });

  imported.forEach((item) => {
    const key = item.trigger.toLowerCase();
    const existing = byTrigger.get(key);
    const id = item.id || existing?.id || `tpl_${now}_${Math.random().toString(16).slice(2)}`;
    const createdAt = existing?.createdAt || item.createdAt || now;
    byTrigger.set(key, {
      ...(existing || {}),
      ...item,
      id,
      createdAt,
      updatedAt: now
    });
  });

  return Array.from(byTrigger.values());
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const trigger = triggerInput.value.trim();
  const text = textInput.value.trim();

  const error = validate(trigger, text);
  if (error) {
    errorEl.textContent = error;
    errorEl.hidden = false;
    return;
  }

  errorEl.hidden = true;
  upsertTemplate(trigger, text);
});

searchInput.addEventListener('input', renderList);
clearBtn.addEventListener('click', resetForm);
exportBtn.addEventListener('click', () => {
  chrome.storage.local.get({ templates: [] }, (data) => {
    const payload = JSON.stringify(data, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `replical-templates-${dateStamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  });
});

importBtn.addEventListener('click', () => {
  importInput.click();
});

importInput.addEventListener('change', () => {
  const file = importInput.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    try {
      const payload = JSON.parse(reader.result);
      const imported = parseImportData(payload);
      const merged = mergeImportedTemplates(imported);
      errorEl.hidden = true;
      saveTemplates(merged);
      resetForm();
    } catch (err) {
      errorEl.textContent = err instanceof Error ? err.message : 'Error al importar el archivo.';
      errorEl.hidden = false;
    } finally {
      importInput.value = '';
    }
  };
  reader.onerror = () => {
    errorEl.textContent = 'No se pudo leer el archivo.';
    errorEl.hidden = false;
    importInput.value = '';
  };
  reader.readAsText(file);
});

loadTemplates();
