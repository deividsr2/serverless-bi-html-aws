/**
 * app.js - DV Dash Studio (Guided 3-Step Flow: Source -> Style -> Visual Canvas)
 */

function loadSavedAiConfig() {
  try {
    // Ensure nothing sensitive remains in persistent localStorage
    localStorage.removeItem('dv_dash_ai_config');
    const raw = sessionStorage.getItem('dv_dash_ai_session');
    if (raw) return JSON.parse(raw);
  } catch {}
  return { provider: 'openai', model: 'gpt-4o-mini', apiKey: '', baseUrl: '' };
}

const state = {
  currentStep: 1,
  activeSource: '',
  sources: [],
  s3Bucket: '',
  s3Prefix: '',
  s3BucketsList: [],
  s3CurrentBrowse: { folders: [], files: [], breadcrumbs: [] },
  s3FilterTerm: '',
  calculatedFields: [], // [{ name, formula, label }]
  schema: {
    columns: [],
    dimensions: [],
    measures: [],
    dates: [],
    sampleRows: [],
    totalRows: 0,
    aiMetadata: null,
    preparedContextPrompt: ''
  },
  aiConfig: loadSavedAiConfig(),
  aiMode: 'full_dash', // 'full_dash' | 'single_widget'
  generatedAiDash: null, // { html, filename, url, title, dataPayload, explanation }
  viewMode: 'blocks', // 'ai_html' | 'blocks'
  fieldsPanelOpen: true,
  htmlBucket: null,
  lastConvertedResult: null,
  theme: 'dark-executive',
  layoutPreset: 'standard',
  sectionOrder: ['kpis', 'charts', 'table'],
  widgets: {
    filters: [], // [{ id, field, label, options }]
    kpis: [],
    charts: [],
    table: null
  },
  activeFilters: {}, // { [field]: value }
  editingWidget: null, // { type: 'kpi'|'chart'|'table', id: string }
  chartInstances: new Map()
};

// DOM Elements
const dom = {
  sourcesGrid: document.getElementById('sourcesGrid'),
  s3BucketSelect: document.getElementById('s3BucketSelect'),
  s3BreadcrumbsBar: document.getElementById('s3BreadcrumbsBar'),
  s3ItemsGrid: document.getElementById('s3ItemsGrid'),
  s3FilterInput: document.getElementById('s3FilterInput'),
  schemaPreviewBox: document.getElementById('schemaPreviewBox'),
  schemaStats: document.getElementById('schemaStats'),
  schemaChips: document.getElementById('schemaChips'),
  sampleTableWrap: document.getElementById('sampleTableWrap'),
  activeSourceBadge: document.getElementById('activeSourceBadge'),
  toolbarSourceName: document.getElementById('toolbarSourceName'),
  canvasLayoutContainer: document.getElementById('canvasLayoutContainer'),
  kpiRowGrid: document.getElementById('kpiRowGrid'),
  chartsRowGrid: document.getElementById('chartsRowGrid'),
  tableRowGrid: document.getElementById('tableRowGrid'),
  sideDrawer: document.getElementById('sideDrawer'),
  drawerTitle: document.getElementById('drawerTitle'),
  drawerBody: document.getElementById('drawerBody'),
  btnCloseDrawer: document.getElementById('btnCloseDrawer'),
  btnCancelDrawer: document.getElementById('btnCancelDrawer'),
  btnSaveDrawer: document.getElementById('btnSaveDrawer'),
  exportModal: document.getElementById('exportModal'),
  exportTitle: document.getElementById('exportTitle'),
  btnDoExport: document.getElementById('btnDoExport'),
  exportFeedbackBox: document.getElementById('exportFeedbackBox'),
  btnStudioAiRefresh: document.getElementById('btnStudioAiRefresh'),
  btnAddKpi: document.getElementById('btnAddKpi'),
  btnAddChart: document.getElementById('btnAddChart'),
  btnExportHtml: document.getElementById('btnExportHtml'),
  btnOpenCalcModal: document.getElementById('btnOpenCalcModal'),
  calcModal: document.getElementById('calcModal'),
  calcFieldName: document.getElementById('calcFieldName'),
  calcFieldFormula: document.getElementById('calcFieldFormula'),
  calcModalChips: document.getElementById('calcModalChips'),
  btnTestFormula: document.getElementById('btnTestFormula'),
  calcTestStatus: document.getElementById('calcTestStatus'),
  calcTestResultBox: document.getElementById('calcTestResultBox'),
  calcFieldsList: document.getElementById('calcFieldsList'),
  btnSaveCalcField: document.getElementById('btnSaveCalcField'),
  canvasAiPromptInput: document.getElementById('canvasAiPromptInput'),
  btnRunCanvasAiPrompt: document.getElementById('btnRunCanvasAiPrompt'),
  studioToast: document.getElementById('studioToast')
};

// =========================================================================
// INITIALIZATION
// =========================================================================
document.addEventListener('DOMContentLoaded', async () => {
  setupNavigation();
  setupDrawerEvents();
  setupActionButtons();
  updateAiBadgeUI();
  updateSourceDependentUI();

  await initS3Explorer();
});

function updateSourceDependentUI() {
  const hasSource = !!state.activeSource;
  document.querySelectorAll('[data-requires-source="1"]').forEach(el => {
    el.classList.toggle('is-locked', !hasSource);
    if (!hasSource) {
      el.dataset.prevTitle = el.dataset.prevTitle || el.title || '';
      el.title = 'Escolha primeiro um Bucket e uma Fonte na Etapa 1';
    } else if (el.dataset.prevTitle) {
      el.title = el.dataset.prevTitle;
    }
  });
}

function requireActiveSource(actionLabel = 'continuar') {
  if (state.activeSource) return true;
  showToast(`⚠️ Escolha primeiro um Bucket e uma Fonte de dados na Etapa 1 para ${actionLabel}.`, 'info');
  switchMainScreen('creator');
  navigateToStep(1);
  return false;
}

// Non-recursive Stepper Navigation
function setupNavigation() {
  window.navigateToStep = (step) => {
    if ((step === 2 || step === 3) && !requireActiveSource('acessar esta etapa')) {
      return;
    }

    switchMainScreen('creator');
    state.currentStep = step;

    const stepLabels = {
      1: '1. Fonte & Preview',
      2: '2. Estilo & Layout',
      3: '3. Studio Canvas'
    };
    const subCrumb = document.getElementById('workspaceBreadcrumbSub');
    if (subCrumb) subCrumb.textContent = stepLabels[step] || '';

    // Update Stepper Nodes
    [1, 2, 3].forEach(s => {
      const node = document.getElementById(`node-step-${s}`);
      const view = document.getElementById(`view-step-${s}`);
      if (!node || !view) return;

      node.classList.remove('active', 'completed');
      view.classList.remove('active');

      if (s === step) {
        node.classList.add('active');
        view.classList.add('active');
      } else if (s < step) {
        node.classList.add('completed');
      }
    });

    if (step === 3) {
      renderCanvas();
    }
  };

  window.toggleMacSidebar = () => {
    const sb = document.getElementById('macSidebar');
    if (!sb) return;
    sb.classList.toggle('collapsed');
  };

  window.onClickSidebarCreator = () => {
    const govScreen = document.getElementById('screenGovernance');
    const isGovOpen = govScreen && govScreen.style.display !== 'none';
    const grp = document.getElementById('macCreatorGroup');
    if (isGovOpen) {
      switchMainScreen('creator');
      grp?.classList.add('open');
    } else {
      grp?.classList.toggle('open');
    }
  };

  window.openSourceFieldsFromSidebar = () => {
    if (!requireActiveSource('ver os campos da fonte')) return;
    switchMainScreen('creator');
    navigateToStep(3);
    if (!state.fieldsPanelOpen) toggleFieldsPanel();
  };

  // Load governance badge count once at startup
  loadGovernanceState().catch(() => {});
}

// =========================================================================
// ETAPA 1: S3 LAKEHOUSE EXPLORER (BUCKETS, PASTAS & FONTES ENRIQUECIDAS)
// =========================================================================
window.switchSourceTab = (tab) => {
  document.getElementById('tabBtnS3').classList.toggle('active', tab === 's3');
  document.getElementById('tabBtnManual').classList.toggle('active', tab === 'manual');
  document.getElementById('tabContentS3').style.display = tab === 's3' ? 'block' : 'none';
  document.getElementById('tabContentManual').style.display = tab === 'manual' ? 'block' : 'none';
};

// 1. Iniciar Explorer: lista os buckets da conta AWS e aguarda o usuário escolher o bucket e a fonte
window.initS3Explorer = async function() {
  try {
    const res = await fetch('/api/lake/buckets');
    const data = await res.json();
    if (data.success && Array.isArray(data.buckets)) {
      state.s3BucketsList = data.buckets;
      if (dom.s3BucketSelect) {
        dom.s3BucketSelect.innerHTML =
          '<option value="">-- Escolha um Bucket S3 --</option>' +
          data.buckets.map(b => `<option value="${b}">🪣 ${b}</option>`).join('');
        dom.s3BucketSelect.value = '';
      }
    }
  } catch (err) {
    console.warn('Erro ao carregar lista de buckets:', err);
  }

  state.s3Bucket = '';
  state.s3Prefix = '';
  if (dom.s3BreadcrumbsBar) {
    dom.s3BreadcrumbsBar.innerHTML = '<span class="crumb root">☁️ Nenhum bucket selecionado</span>';
  }
  if (dom.s3ItemsGrid) {
    dom.s3ItemsGrid.innerHTML = `
      <div style="grid-column: 1 / -1; color: var(--text-muted); padding: 34px 20px; text-align: center;">
        <span style="font-size: 1.8rem; display: block; margin-bottom: 8px;">🪣</span>
        <strong>Escolha um Bucket S3 acima</strong> (ou clique em <em>✏️ Outro Bucket</em>) para listar as pastas e selecionar sua fonte de dados.
      </div>
    `;
  }
};

window.refreshS3Explorer = async function() {
  if (!state.s3Bucket) {
    showToast('Selecione um bucket S3 primeiro.', 'info');
    return;
  }
  await browseS3(state.s3Bucket, state.s3Prefix);
};

window.onS3BucketChanged = async function(bucket) {
  state.s3Bucket = bucket;
  state.s3Prefix = '';
  state.activeSource = '';
  state.schema = { columns: [], dimensions: [], measures: [], dates: [], sampleRows: [], totalRows: 0, aiMetadata: null, preparedContextPrompt: '' };
  if (dom.schemaPreviewBox) dom.schemaPreviewBox.style.display = 'none';
  if (dom.activeSourceBadge) dom.activeSourceBadge.textContent = '';
  if (dom.toolbarSourceName) dom.toolbarSourceName.textContent = 'Tabela';
  updateSourceDependentUI();

  if (!bucket) {
    if (dom.s3BreadcrumbsBar) dom.s3BreadcrumbsBar.innerHTML = '<span class="crumb root">☁️ Nenhum bucket selecionado</span>';
    if (dom.s3ItemsGrid) {
      dom.s3ItemsGrid.innerHTML = `
        <div style="grid-column: 1 / -1; color: var(--text-muted); padding: 34px 20px; text-align: center;">
          <span style="font-size: 1.8rem; display: block; margin-bottom: 8px;">🪣</span>
          <strong>Escolha um Bucket S3 acima</strong> para listar as pastas e selecionar sua fonte de dados.
        </div>
      `;
    }
    return;
  }
  await browseS3(state.s3Bucket, '');
};

window.promptCustomBucket = async function() {
  const custom = prompt('Digite o nome do Bucket S3 no AWS:', state.s3Bucket);
  if (custom && custom.trim()) {
    const cleanBucket = custom.trim();
    state.s3Bucket = cleanBucket;
    state.s3Prefix = '';

    if (dom.s3BucketSelect) {
      let opt = Array.from(dom.s3BucketSelect.options).find(o => o.value === cleanBucket);
      if (!opt) {
        opt = document.createElement('option');
        opt.value = cleanBucket;
        opt.textContent = `🪣 ${cleanBucket}`;
        dom.s3BucketSelect.appendChild(opt);
      }
      dom.s3BucketSelect.value = cleanBucket;
    }

    await browseS3(cleanBucket, '');
  }
};

window.browseS3 = async function(bucket, prefix = '') {
  state.s3Bucket = bucket;
  state.s3Prefix = prefix;

  if (dom.s3ItemsGrid) {
    dom.s3ItemsGrid.innerHTML = `
      <div style="grid-column: 1 / -1; color: var(--text-muted); padding: 30px; text-align: center;">
        <span style="font-size: 1.5rem; display: block; margin-bottom: 8px;">⏳</span>
        Navegando no bucket <code>${bucket}</code> ${prefix ? `pasta <code>${prefix}</code>` : ''}...
      </div>
    `;
  }

  try {
    const res = await fetch('/api/lake/browse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bucket, prefix })
    });
    const data = await res.json();

    if (data.success) {
      state.s3CurrentBrowse = data;
      renderS3Breadcrumbs(data.breadcrumbs || []);
      renderS3Items();
    } else {
      if (dom.s3ItemsGrid) {
        dom.s3ItemsGrid.innerHTML = `
          <div style="grid-column: 1 / -1; color: var(--danger); padding: 24px; text-align: center;">
            ❌ Erro ao listar bucket <strong>${bucket}</strong>: ${data.error}
          </div>
        `;
      }
    }
  } catch (e) {
    if (dom.s3ItemsGrid) {
      dom.s3ItemsGrid.innerHTML = `
        <div style="grid-column: 1 / -1; color: var(--danger); padding: 24px; text-align: center;">
          Falha de conexão: ${e.message}
        </div>
      `;
    }
  }
};

window.renderS3Breadcrumbs = function(breadcrumbs) {
  if (!dom.s3BreadcrumbsBar) return;
  dom.s3BreadcrumbsBar.innerHTML = '';

  breadcrumbs.forEach((crumb, idx) => {
    const isLast = idx === breadcrumbs.length - 1;
    const span = document.createElement('span');
    span.className = `crumb ${isLast ? 'active' : ''}`;
    span.textContent = crumb.name;
    if (!isLast) {
      span.onclick = () => navigateS3Folder(crumb.prefix);
    }
    dom.s3BreadcrumbsBar.appendChild(span);

    if (!isLast) {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '>';
      dom.s3BreadcrumbsBar.appendChild(sep);
    }
  });
};

window.renderS3Items = function() {
  if (!dom.s3ItemsGrid) return;
  dom.s3ItemsGrid.innerHTML = '';

  const { folders = [], files = [] } = state.s3CurrentBrowse;
  const filter = (state.s3FilterTerm || '').toLowerCase().trim();

  const filteredFolders = folders.filter(f => !filter || f.name.toLowerCase().includes(filter));
  const filteredFiles = files.filter(f => !filter || f.name.toLowerCase().includes(filter));

  // Up folder item if inside subfolder
  if (state.s3Prefix) {
    const upCard = document.createElement('div');
    upCard.className = 's3-item-card up-dir';
    upCard.innerHTML = `
      <div class="s3-item-top">
        <span class="s3-item-icon">⬅️</span>
        <div>
          <div class="s3-item-title">.. Voltar Nível Acima</div>
          <div class="s3-item-meta" style="font-size: 0.72rem; color: var(--text-muted);">Retornar à pasta anterior</div>
        </div>
      </div>
    `;
    upCard.onclick = () => navigateUpS3Folder();
    dom.s3ItemsGrid.appendChild(upCard);
  }

  // Render Folders
  filteredFolders.forEach(folder => {
    const card = document.createElement('div');
    card.className = `s3-item-card folder ${folder.isCurated ? 'curated' : ''}`;
    card.innerHTML = `
      <div class="s3-item-top">
        <span class="s3-item-icon">📁</span>
        <div style="flex: 1;">
          <div class="s3-item-title">${folder.name}/</div>
          <div style="font-size: 0.72rem; color: var(--text-sub); margin-top: 2px;">Diretório S3</div>
        </div>
      </div>
      <div class="s3-item-meta">
        ${folder.isCurated ? '<span class="badge-curated">✨ Camada Enriquecida</span>' : '<span style="color: var(--text-muted);">Pasta</span>'}
        <span style="font-size: 0.75rem; color: #93c5fd;">Abrir ➔</span>
      </div>
    `;
    card.onclick = () => navigateS3Folder(folder.prefix);
    dom.s3ItemsGrid.appendChild(card);
  });

  // Render Files (Parquet, CSV, etc.)
  filteredFiles.forEach(file => {
    const isSelected = state.activeSource === file.path;
    const card = document.createElement('div');
    card.className = `s3-item-card file ${file.isCurated ? 'curated' : ''} ${isSelected ? 'selected' : ''}`;
    card.dataset.path = file.path;

    const icon = file.isParquet ? '⚡' : '📄';

    card.innerHTML = `
      <div class="s3-item-top">
        <span class="s3-item-icon">${icon}</span>
        <div style="flex: 1;">
          <div class="s3-item-title">${file.name}</div>
          <div style="font-size: 0.72rem; color: var(--text-sub); margin-top: 2px;">${file.path}</div>
        </div>
      </div>
      <div class="s3-item-meta">
        <div style="display: flex; gap: 6px; align-items: center;">
          <span class="pill-badge s3">${file.format.toUpperCase()}</span>
          ${file.isCurated ? '<span class="badge-curated">✨ Enriquecida</span>' : ''}
        </div>
        <span>${file.size}</span>
      </div>
    `;
    card.onclick = async () => {
      await selectSource(file.path);
    };
    dom.s3ItemsGrid.appendChild(card);
  });

  if (!state.s3Prefix && filteredFolders.length === 0 && filteredFiles.length === 0) {
    dom.s3ItemsGrid.innerHTML = `
      <div style="grid-column: 1 / -1; color: var(--text-muted); padding: 30px; text-align: center;">
        Nenhum arquivo Parquet ou pasta encontrado no bucket <code>${state.s3Bucket}</code>.
      </div>
    `;
  }
};

window.navigateS3Folder = function(prefix) {
  browseS3(state.s3Bucket, prefix);
};

window.navigateUpS3Folder = function() {
  if (!state.s3Prefix) return;
  const parts = state.s3Prefix.replace(/\/$/, '').split('/');
  parts.pop();
  const parentPrefix = parts.length > 0 ? parts.join('/') + '/' : '';
  navigateS3Folder(parentPrefix);
};

window.filterS3Items = function(term) {
  state.s3FilterTerm = term;
  renderS3Items();
};

async function selectSource(sourcePath) {
  state.activeSource = sourcePath;

  // Atualiza destaque no grid
  document.querySelectorAll('.s3-item-card.file').forEach(c => {
    c.classList.toggle('selected', c.dataset.path === sourcePath);
  });

  const shortName = sourcePath.split('/').pop();
  if (dom.activeSourceBadge) dom.activeSourceBadge.textContent = shortName;
  if (dom.toolbarSourceName) dom.toolbarSourceName.textContent = shortName;
  updateSourceDependentUI();

  await loadSchema(sourcePath);
}

async function loadSchema(sourcePath) {
  dom.schemaPreviewBox.style.display = 'block';
  dom.schemaChips.innerHTML = '<span style="color: var(--text-muted); font-size: 0.8rem;">Inspecionando schema no DuckDB...</span>';

  try {
    const res = await fetch('/api/lake/schema', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourcePath })
    });
    const data = await res.json();
    if (data.success) {
      state.schema = data;
      renderSchemaPreview(data);
      const readyBanner = document.getElementById('schemaReadyBanner');
      if (readyBanner) readyBanner.style.display = 'block';
      const hintEl = document.getElementById('studioOfficialSourceHint');
      if (hintEl) hintEl.textContent = `Fonte Oficial: ${sourcePath}`;
      const metaBox = document.getElementById('aiMetadataPreviewBox');
      if (metaBox && data.aiMetadata) {
        metaBox.textContent = JSON.stringify(data.aiMetadata, null, 2);
      }
      if (typeof renderFieldsPanel === 'function') renderFieldsPanel();
    } else {
      dom.schemaChips.innerHTML = `<span style="color: var(--danger); font-size: 0.8rem;">Erro no schema: ${data.error}</span>`;
    }
  } catch (e) {
    dom.schemaChips.innerHTML = `<span style="color: var(--danger); font-size: 0.8rem;">Falha: ${e.message}</span>`;
  }
}

function renderSchemaPreview(schema) {
  dom.schemaStats.textContent = `(${schema.totalRows.toLocaleString('pt-BR')} linhas • ${schema.columns.length} colunas)`;
  dom.schemaChips.innerHTML = '';

  const cols = schema.columns || [];
  cols.forEach(col => {
    const tag = document.createElement('span');
    const type = (col.column_type || '').toUpperCase();
    const isNum = ['INT', 'FLOAT', 'DOUBLE', 'DECIMAL', 'BIGINT'].some(t => type.includes(t));
    const isDt = ['DATE', 'TIME'].some(t => type.includes(t)) || col.column_name.includes('dt_') || col.column_name.includes('date');

    tag.className = `schema-tag ${isNum ? 'num' : (isDt ? 'dt' : 'str')}`;
    tag.innerHTML = `<strong>${col.column_name}</strong> <span style="opacity: 0.7; font-size: 0.7rem;">(${type})</span>`;
    dom.schemaChips.appendChild(tag);
  });

  // Sample Table
  const sample = schema.sampleRows || [];
  if (sample.length > 0) {
    let html = '<table class="sample-grid"><thead><tr>';
    cols.slice(0, 8).forEach(c => {
      html += `<th>${c.column_name}</th>`;
    });
    html += '</tr></thead><tbody>';

    sample.slice(0, 5).forEach(row => {
      html += '<tr>';
      cols.slice(0, 8).forEach(c => {
        html += `<td>${row[c.column_name] ?? '-'}</td>`;
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
    dom.sampleTableWrap.innerHTML = html;
  } else {
    dom.sampleTableWrap.innerHTML = '<div style="padding: 10px; color: var(--text-muted);">Sem registros de amostra.</div>';
  }
}

// Manual Data Input & Parquet Conversion
document.getElementById('btnSaveManual').addEventListener('click', async () => {
  const content = document.getElementById('manualDataText').value.trim();
  const name = document.getElementById('manualTableName').value.trim() || `manual_${Date.now()}`;
  const uploadToS3 = document.getElementById('chkUploadS3').checked;

  if (!content) {
    alert('Cole os dados antes de salvar.');
    return;
  }

  const btn = document.getElementById('btnSaveManual');
  btn.disabled = true;
  btn.textContent = 'Convertendo e Salvando Parquet...';

  try {
    const res = await fetch('/api/lake/save-manual-parquet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, data: content, uploadToS3 })
    });
    const data = await res.json();
    if (data.success) {
      if (data.parquet?.isS3 && typeof navigateS3Folder === 'function') {
        const bucketSel = document.getElementById('s3BucketSelect');
        if (bucketSel && !state.currentBucket) {
          state.currentBucket = 'dsr-flowlake-lakehouse';
          bucketSel.value = state.currentBucket;
        }
        try { await navigateS3Folder('manual/'); } catch (_) {}
      }
      await selectSource(data.parquet.path);
      switchSourceTab('s3');
      showToast(`Parquet "${data.parquet.name}" salvo e selecionado!`, 'success');
    } else {
      showToast('Erro ao converter: ' + data.error, 'error');
    }
  } catch (err) {
    showToast('Falha: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Converter para Parquet & Usar';
  }
});

window.handleManualCsvFileUpload = (event) => {
  const file = event?.target?.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const content = String(reader.result || '').trim();
    if (!content) return showToast('Arquivo CSV vazio.', 'error');
    const baseName = file.name.replace(/\.(csv|txt|tsv)$/i, '').replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
    const nameInput = document.getElementById('manualTableName');
    const textInput = document.getElementById('manualDataText');
    if (nameInput) nameInput.value = baseName || 'upload_csv';
    if (textInput) textInput.value = content;
    showToast(`CSV "${file.name}" carregado! Clique em "Converter para Parquet & Usar".`, 'success');
  };
  reader.onerror = () => showToast('Erro ao ler o arquivo CSV.', 'error');
  reader.readAsText(file, 'utf-8');
  event.target.value = '';
};

window.fillSampleData = () => {
  document.getElementById('manualTableName').value = 'vendas_estoque_loja_sp';
  document.getElementById('manualDataText').value =
`id_prod,ds_prod,qt_venda,estoque_saldo,alerta_estoque
101,Cafe Especial Gourmet 500g,120,10,Estoque critico
102,Leite Integral Longa Vida 1L,300,-15,Ruptura total
103,Arroz Tipo 1 Nobre 5kg,45,60,Estoque normal
104,Feijao Preto Carioca 1kg,140,-5,Ruptura total
105,Azeite Extra Virgem 500ml,85,40,Estoque normal`;
};

// =========================================================================
// ETAPA 2: ESCOLHA DO TEMA / BACKGROUND & ESTRUTURA
// =========================================================================
window.selectTheme = (theme) => {
  state.theme = theme;
  document.body.className = theme;
  document.querySelectorAll('.theme-card').forEach(c => {
    c.classList.toggle('selected', c.dataset.theme === theme);
  });
};

window.selectLayout = (layout) => {
  state.layoutPreset = layout;
  document.querySelectorAll('.layout-card').forEach(c => {
    c.classList.toggle('selected', c.dataset.layout === layout);
  });
};

window.launchCanvasStudio = async () => {
  // 1. Initialize layout structure
  await applyLayoutPreset(state.layoutPreset);

  // 2. Switch to Step 3 visually
  navigateToStep(3);

  // 3. If blank layout, render the clean empty canvas with helpful guidance
  if (state.layoutPreset === 'blank') {
    renderCanvas();
    return;
  }

  // 4. If auto-configure AI is checked, map detected fields and fetch
  const shouldAutoAi = document.getElementById('chkAutoConfigureAi').checked;
  if (shouldAutoAi) {
    await autoConfigureWithAi();
  } else {
    await refreshAllWidgets();
  }
};

// =========================================================================
// ETAPA 3: STUDIO VISUAL CANVAS & DIRECT CLICK-TO-CONFIGURE
// =========================================================================
async function applyLayoutPreset(preset) {
  // Clear charts
  state.chartInstances.forEach(c => c.destroy());
  state.chartInstances.clear();
  state.widgets.filters = [];
  state.activeFilters = {};

  if (preset === 'standard') {
    state.widgets.kpis = [
      { id: 'kpi_1', title: 'Vendas Totais', field: 'qt_venda', agg: 'SUM', isRupture: false, format: 'currency', color: 'blue', icon: '💰', formattedVal: '...' },
      { id: 'kpi_2', title: 'Estoque Disponível', field: 'estoque_saldo', agg: 'SUM', isRupture: false, format: 'number', color: 'green', icon: '📦', formattedVal: '...' },
      { id: 'kpi_3', title: 'Itens em Ruptura', field: 'estoque_saldo', agg: 'SUM', isRupture: true, ruptureType: 'stock_zero', format: 'number', color: 'red', icon: '⚠️', formattedVal: '...' }
    ];
    state.widgets.charts = [
      { id: 'chart_1', title: 'Top Produtos por Venda', type: 'bar', xDim: 'ds_prod', yMetric: 'qt_venda', yMetric2: 'estoque_saldo', agg: 'SUM', limit: 10 },
      { id: 'chart_2', title: 'Distribuição de Saldo', type: 'doughnut', xDim: 'ds_prod', yMetric: 'estoque_saldo', agg: 'SUM', limit: 6 }
    ];
    state.widgets.table = {
      id: 'table_1',
      title: 'Detalhamento Analítico',
      columns: ['ds_prod', 'qt_venda', 'estoque_saldo', 'alerta_estoque'],
      sortCol: 'qt_venda',
      sortDir: 'DESC',
      ruptureCol: 'estoque_saldo',
      rows: []
    };
  } else if (preset === 'kpi_heavy') {
    state.widgets.kpis = [
      { id: 'kpi_1', title: 'Vendas Totais', field: 'qt_venda', agg: 'SUM', isRupture: false, format: 'currency', color: 'blue', icon: '💰', formattedVal: '...' },
      { id: 'kpi_2', title: 'Estoque Inicial', field: 'estoque_inicial', agg: 'SUM', isRupture: false, format: 'number', color: 'purple', icon: '🏭', formattedVal: '...' },
      { id: 'kpi_3', title: 'Estoque Saldo', field: 'estoque_saldo', agg: 'SUM', isRupture: false, format: 'number', color: 'green', icon: '📦', formattedVal: '...' },
      { id: 'kpi_4', title: 'Rupturas Críticas', field: 'estoque_saldo', agg: 'SUM', isRupture: true, ruptureType: 'stock_zero', format: 'number', color: 'red', icon: '⚠️', formattedVal: '...' }
    ];
    state.widgets.charts = [
      { id: 'chart_1', title: 'Comparativo Venda vs Estoque', type: 'bar', xDim: 'ds_prod', yMetric: 'qt_venda', yMetric2: 'estoque_saldo', agg: 'SUM', limit: 10 }
    ];
    state.widgets.table = {
      id: 'table_1',
      title: 'Tabela de Auditoria',
      columns: ['ds_prod', 'qt_venda', 'estoque_saldo', 'alerta_estoque'],
      sortCol: 'estoque_saldo',
      sortDir: 'ASC',
      ruptureCol: 'estoque_saldo',
      rows: []
    };
  } else if (preset === 'compact') {
    state.widgets.kpis = [
      { id: 'kpi_1', title: 'Volume de Vendas', field: 'qt_venda', agg: 'SUM', isRupture: false, format: 'currency', color: 'blue', icon: '💰', formattedVal: '...' },
      { id: 'kpi_2', title: 'Rupturas', field: 'estoque_saldo', agg: 'SUM', isRupture: true, ruptureType: 'stock_zero', format: 'number', color: 'red', icon: '⚠️', formattedVal: '...' }
    ];
    state.widgets.charts = [
      { id: 'chart_1', title: 'Top Vendas', type: 'bar', xDim: 'ds_prod', yMetric: 'qt_venda', agg: 'SUM', limit: 8 }
    ];
    state.widgets.table = null;
  } else {
    // Blank Layout
    state.widgets.kpis = [];
    state.widgets.charts = [];
    state.widgets.table = null;
  }

  adjustWidgetsToAvailableColumns();
}

function adjustWidgetsToAvailableColumns() {
  const colNames = state.schema.columns.map(c => c.column_name);
  if (colNames.length === 0) return;

  const numCols = state.schema.measures.map(m => m.name);
  const textCols = state.schema.dimensions.map(d => d.name);

  state.widgets.kpis.forEach(k => {
    if (!colNames.includes(k.field)) {
      k.field = numCols[0] || colNames[0];
    }
  });

  state.widgets.charts.forEach(c => {
    if (!colNames.includes(c.xDim)) {
      c.xDim = textCols.find(t => t.includes('prod') || t.includes('nome')) || textCols[0] || colNames[0];
    }
    if (!colNames.includes(c.yMetric)) {
      c.yMetric = numCols[0] || colNames[0];
    }
    if (c.yMetric2 && !colNames.includes(c.yMetric2)) {
      c.yMetric2 = numCols[1] || null;
    }
  });

  if (state.widgets.table) {
    state.widgets.table.columns = state.widgets.table.columns.filter(c => colNames.includes(c));
    if (state.widgets.table.columns.length === 0) {
      state.widgets.table.columns = colNames.slice(0, 5);
    }
  }
}

async function autoConfigureWithAi() {
  dom.btnStudioAiRefresh.disabled = true;
  dom.btnStudioAiRefresh.textContent = '⚡ Analisando Campos com IA...';

  try {
    const res = await fetch('/api/ai/auto-configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourcePath: state.activeSource })
    });
    const data = await res.json();
    if (data.success && data.config) {
      const cfg = data.config;
      if (state.widgets.kpis[0]) {
        state.widgets.kpis[0].field = cfg.kpi1.field;
        state.widgets.kpis[0].title = cfg.kpi1.title;
        state.widgets.kpis[0].format = cfg.kpi1.format;
      }
      if (state.widgets.kpis[1]) {
        state.widgets.kpis[1].field = cfg.kpi2.field;
        state.widgets.kpis[1].title = cfg.kpi2.title;
        state.widgets.kpis[1].format = cfg.kpi2.format;
      }
      if (state.widgets.kpis[2]) {
        state.widgets.kpis[2].field = cfg.kpi3.field;
        state.widgets.kpis[2].title = cfg.kpi3.title;
        state.widgets.kpis[2].isRupture = true;
        state.widgets.kpis[2].ruptureType = cfg.kpi3.ruptureType;
        state.widgets.kpis[2].alertCol = cfg.kpi3.alertCol;
      }
      if (state.widgets.charts[0]) {
        state.widgets.charts[0].title = cfg.chart1.title;
        state.widgets.charts[0].xDim = cfg.chart1.xDim;
        state.widgets.charts[0].yMetric = cfg.chart1.yMetric;
        state.widgets.charts[0].yMetric2 = cfg.chart1.yMetric2;
      }
      if (state.widgets.charts[1]) {
        state.widgets.charts[1].title = cfg.chart2.title;
        state.widgets.charts[1].type = cfg.chart2.type;
        state.widgets.charts[1].xDim = cfg.chart2.xDim;
        state.widgets.charts[1].yMetric = cfg.chart2.yMetric;
      }
      if (state.widgets.table) {
        state.widgets.table.columns = cfg.table.columns;
        state.widgets.table.sortCol = cfg.table.sortCol;
        state.widgets.table.ruptureCol = cfg.table.ruptureCol;
      }
      await refreshAllWidgets();
    }
  } catch (err) {
    console.error('Falha no auto-configure:', err);
  } finally {
    dom.btnStudioAiRefresh.disabled = false;
    dom.btnStudioAiRefresh.textContent = '⚡ Auto-Configurar IA';
  }
}

// Action buttons
function setupActionButtons() {
  dom.btnStudioAiRefresh.addEventListener('click', autoConfigureWithAi);

  dom.btnAddKpi.addEventListener('click', async () => {
    const numCols = state.schema.measures.map(m => m.name);
    const newKpi = {
      id: `kpi_${Date.now()}`,
      title: 'Novo Indicador',
      field: numCols[0] || state.schema.columns[0]?.column_name || 'qt_venda',
      agg: 'SUM',
      isRupture: false,
      format: 'number',
      color: 'blue',
      icon: '📊',
      formattedVal: '...'
    };
    state.widgets.kpis.push(newKpi);
    await refreshWidget('kpi', newKpi.id);
    renderCanvas();
    openInspector('kpi', newKpi.id);
  });

  dom.btnAddChart.addEventListener('click', async () => {
    const textCols = state.schema.dimensions.map(d => d.name);
    const numCols = state.schema.measures.map(m => m.name);
    const newChart = {
      id: `chart_${Date.now()}`,
      title: 'Novo Gráfico',
      type: 'bar',
      xDim: textCols[0] || state.schema.columns[0]?.column_name || 'ds_prod',
      yMetric: numCols[0] || state.schema.columns[1]?.column_name || 'qt_venda',
      agg: 'SUM',
      limit: 10
    };
    state.widgets.charts.push(newChart);
    renderCanvas();
    await refreshWidget('chart', newChart.id);
    openInspector('chart', newChart.id);
  });

  dom.btnExportHtml.addEventListener('click', () => {
    openExportModal();
  });

  dom.btnDoExport.addEventListener('click', handleExportStandaloneHtml);

  // Calculated Field Modal
  if (dom.btnOpenCalcModal) {
    dom.btnOpenCalcModal.addEventListener('click', openCalcModal);
  }
  if (dom.btnTestFormula) {
    dom.btnTestFormula.addEventListener('click', testFormula);
  }
  if (dom.btnSaveCalcField) {
    dom.btnSaveCalcField.addEventListener('click', handleSaveCalcField);
  }

  // Canvas AI Prompt
  if (dom.btnRunCanvasAiPrompt) {
    dom.btnRunCanvasAiPrompt.addEventListener('click', runCanvasAiPrompt);
  }
  if (dom.canvasAiPromptInput) {
    dom.canvasAiPromptInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        runCanvasAiPrompt();
      }
    });
  }
}

// Parallel queries execution
window.refreshAllWidgets = async function() {
  const promises = [];
  for (const k of state.widgets.kpis) {
    promises.push(refreshWidget('kpi', k.id));
  }
  for (const c of state.widgets.charts) {
    promises.push(refreshWidget('chart', c.id));
  }
  if (state.widgets.table) {
    promises.push(refreshWidget('table', state.widgets.table.id));
  }
  await Promise.all(promises);
  renderCanvas();
};

async function refreshWidget(type, id) {
  if (type === 'kpi') {
    const kpi = state.widgets.kpis.find(k => k.id === id);
    if (!kpi) return;
    try {
      const res = await fetch('/api/widget/query-kpi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePath: state.activeSource,
          calculatedFields: state.calculatedFields || [],
          filters: state.activeFilters || {},
          field: kpi.field,
          agg: kpi.agg,
          isRupture: kpi.isRupture,
          ruptureType: kpi.ruptureType,
          alertCol: kpi.alertCol,
          customRule: kpi.customRule,
          format: kpi.format
        })
      });
      const data = await res.json();
      kpi.formattedVal = data.formattedVal !== undefined ? data.formattedVal : '0';
      kpi.rate = data.rate || null;
    } catch (e) {
      console.warn('Erro ao atualizar KPI:', e);
      kpi.formattedVal = '0';
    }
  } else if (type === 'chart') {
    const chart = state.widgets.charts.find(c => c.id === id);
    if (!chart) return;
    try {
      const res = await fetch('/api/widget/query-chart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePath: state.activeSource,
          calculatedFields: state.calculatedFields || [],
          filters: state.activeFilters || {},
          xDim: chart.xDim,
          yMetric: chart.yMetric,
          yMetric2: chart.yMetric2,
          agg: chart.agg,
          limit: chart.limit,
          chartType: chart.type,
          isDate: !!chart.isDate
        })
      });
      const data = await res.json();
      if (data.success && data.chartData) {
        chart.chartData = data.chartData;
      }
    } catch (e) {
      console.warn('Erro ao atualizar Gráfico:', e);
    }
  } else if (type === 'table') {
    const table = state.widgets.table;
    if (!table) return;
    try {
      const res = await fetch('/api/widget/query-table', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePath: state.activeSource,
          calculatedFields: state.calculatedFields || [],
          filters: state.activeFilters || {},
          columns: table.columns,
          sortCol: table.sortCol,
          sortDir: table.sortDir,
          ruptureCol: table.ruptureCol,
          limit: 50
        })
      });
      const data = await res.json();
      table.rows = Array.isArray(data.rows) ? data.rows : [];
    } catch (e) {
      console.warn('Erro ao atualizar Tabela:', e);
      table.rows = [];
    }
  }
}

// =========================================================================
// SECTION & WIDGET REORDERING & POSITIONING
// =========================================================================
function applySectionOrderDOM() {
  if (!state.sectionOrder) state.sectionOrder = ['kpis', 'charts', 'table'];
  const container = dom.canvasLayoutContainer;
  if (!container) return;

  state.sectionOrder.forEach((secKey, idx) => {
    const secEl = document.getElementById(`section-${secKey}`);
    if (secEl) {
      container.appendChild(secEl);
      // Atualizar estado dos botões de mover seção
      const capKey = secKey.charAt(0).toUpperCase() + secKey.slice(1);
      const btnUp = document.getElementById(`btnMoveSec${capKey}Up`);
      const btnDown = document.getElementById(`btnMoveSec${capKey}Down`);
      if (btnUp) btnUp.disabled = idx === 0;
      if (btnDown) btnDown.disabled = idx === state.sectionOrder.length - 1;
    }
  });
}

window.moveSection = function(sectionKey, direction) {
  if (!state.sectionOrder) state.sectionOrder = ['kpis', 'charts', 'table'];
  const idx = state.sectionOrder.indexOf(sectionKey);
  if (idx === -1) return;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= state.sectionOrder.length) return;

  const temp = state.sectionOrder[idx];
  state.sectionOrder[idx] = state.sectionOrder[targetIdx];
  state.sectionOrder[targetIdx] = temp;

  applySectionOrderDOM();
  showToast(`Posição da seção atualizada!`, 'info');
};

window.moveWidget = function(type, id, direction) {
  if (type === 'kpi') {
    const idx = state.widgets.kpis.findIndex(k => k.id === id);
    if (idx === -1) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= state.widgets.kpis.length) return;
    const temp = state.widgets.kpis[idx];
    state.widgets.kpis[idx] = state.widgets.kpis[targetIdx];
    state.widgets.kpis[targetIdx] = temp;
    renderCanvas();
  } else if (type === 'chart') {
    const idx = state.widgets.charts.findIndex(c => c.id === id);
    if (idx === -1) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= state.widgets.charts.length) return;
    const temp = state.widgets.charts[idx];
    state.widgets.charts[idx] = state.widgets.charts[targetIdx];
    state.widgets.charts[targetIdx] = temp;
    renderCanvas();
  }
};

window.toggleChartWidth = function(id) {
  const chart = state.widgets.charts.find(c => c.id === id);
  if (!chart) return;
  chart.fullWidth = !chart.fullWidth;
  renderCanvas();
  showToast(chart.fullWidth ? 'Gráfico expandido para largura total (100%)' : 'Gráfico ajustado para meia largura (50%)', 'info');
};

window.enterBlankCanvasFromSource = async function() {
  if (!state.activeSource) {
    alert('Selecione uma fonte de dados no Lakehouse primeiro.');
    return;
  }
  state.layoutPreset = 'blank';
  state.generatedAiDash = null;
  state.viewMode = 'blocks';
  await applyLayoutPreset('blank');
  navigateToStep(3);
  updateAiBadgeUI();
};

// Canvas Rendering
function renderCanvas() {
  const aiStage = document.getElementById('aiHtmlDashboardStage');
  const filtersBar = document.getElementById('dashboardFiltersBar');
  const layoutCont = dom.canvasLayoutContainer;

  if (state.viewMode === 'ai_html' && state.generatedAiDash?.html) {
    if (aiStage) aiStage.style.display = 'flex';
    if (layoutCont) layoutCont.style.display = 'none';
    if (filtersBar) filtersBar.style.display = 'none';
    renderFieldsPanel();
    return;
  }

  if (aiStage) aiStage.style.display = 'none';
  if (layoutCont) layoutCont.style.display = 'flex';

  const isBlank = state.widgets.kpis.length === 0 && state.widgets.charts.length === 0 && !state.widgets.table;

  const secKpis = document.getElementById('section-kpis');
  const secCharts = document.getElementById('section-charts');
  const secTable = document.getElementById('section-table');

  if (isBlank) {
    if (secKpis) secKpis.style.display = 'none';
    if (secCharts) secCharts.style.display = 'none';
    if (secTable) secTable.style.display = 'none';
    if (filtersBar) filtersBar.style.display = 'none';

    let blankEl = document.getElementById('canvasBlankPlaceholder');
    if (!blankEl) {
      blankEl = document.createElement('div');
      blankEl.id = 'canvasBlankPlaceholder';
      blankEl.innerHTML = `
        <div style="background: var(--bg-card); border: 2px dashed rgba(139,92,246,0.45); border-radius: 18px; padding: 44px; text-align: center; margin: 24px auto; max-width: 680px; box-shadow: 0 8px 32px rgba(0,0,0,0.2);">
          <div style="font-size: 3rem; margin-bottom: 12px;">✨</div>
          <h3 style="font-size: 1.25rem; font-weight: 800; margin-bottom: 8px;">Canvas Pronto! Peça seu Dashboard em HTML à IA</h3>
          <p style="font-size: 0.9rem; color: var(--text-muted); margin-bottom: 22px; line-height: 1.5;">
            O schema da fonte já foi mapeado automaticamente. Insira sua API Key acima, clique nos campos da esquerda se quiser e descreva o dashboard que deseja — tudo será montado com <strong>Chart.js</strong> e dados reais da fonte oficial.
          </p>
          <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
            <button class="btn btn-ai" onclick="document.getElementById('canvasAiPromptInput').focus()">✨ Descrever Dash para a IA</button>
            <button class="btn btn-secondary" onclick="setAiPromptMode('single_widget'); document.getElementById('canvasAiPromptInput').focus()">📊 Criar 1 Gráfico</button>
            <button class="btn btn-secondary" onclick="openConvertHtmlModal()">🔄 Colar HTML Pronto</button>
            <button class="btn btn-secondary" onclick="document.getElementById('btnAddChart').click()">+ Gráfico Manual</button>
          </div>
        </div>
      `;
      dom.canvasLayoutContainer.appendChild(blankEl);
    } else {
      blankEl.style.display = 'block';
    }
    renderFieldsPanel();
    return;
  }

  const blankEl = document.getElementById('canvasBlankPlaceholder');
  if (blankEl) blankEl.style.display = 'none';

  // Toggle sections based on content
  if (secKpis) secKpis.style.display = state.widgets.kpis.length > 0 ? 'flex' : 'none';
  if (secCharts) secCharts.style.display = state.widgets.charts.length > 0 ? 'flex' : 'none';
  if (secTable) secTable.style.display = state.widgets.table ? 'flex' : 'none';

  // Badges count
  const kpiBadge = document.getElementById('kpiCountBadge');
  if (kpiBadge) kpiBadge.textContent = `${state.widgets.kpis.length} card${state.widgets.kpis.length === 1 ? '' : 's'}`;

  const chartBadge = document.getElementById('chartCountBadge');
  if (chartBadge) chartBadge.textContent = `${state.widgets.charts.length} gráfico${state.widgets.charts.length === 1 ? '' : 's'}`;

  const tableBadge = document.getElementById('tableCountBadge');
  if (tableBadge) tableBadge.textContent = state.widgets.table ? (state.widgets.table.rows?.length ? `${state.widgets.table.rows.length} linhas` : '1 tabela') : '0 tabelas';

  applySectionOrderDOM();
  renderDashboardFiltersBar();
  renderFieldsPanel();
  renderKpis();
  renderCharts();
  renderTable();
}

function renderKpis() {
  dom.kpiRowGrid.innerHTML = '';
  const total = state.widgets.kpis.length;

  state.widgets.kpis.forEach((k, idx) => {
    const slot = document.createElement('div');
    slot.className = `canvas-slot ${state.editingWidget?.id === k.id ? 'editing' : ''}`;
    slot.dataset.widgetType = 'kpi';
    slot.dataset.widgetId = k.id;
    slot.draggable = true;

    slot.innerHTML = `
      <div class="slot-top-toolbar" onclick="event.stopPropagation()">
        <span class="slot-drag-handle" title="Segure e arraste para reordenar posição">⠿</span>
        <button type="button" class="slot-btn" title="Mover para esquerda" ${idx === 0 ? 'disabled' : ''} onclick="moveWidget('kpi', '${k.id}', -1)">◀</button>
        <button type="button" class="slot-btn" title="Mover para direita" ${idx === total - 1 ? 'disabled' : ''} onclick="moveWidget('kpi', '${k.id}', 1)">▶</button>
        <button type="button" class="slot-btn" title="Configurar este KPI" onclick="openInspector('kpi', '${k.id}')">⚙️</button>
        <button type="button" class="slot-btn danger" title="Excluir este KPI" onclick="deleteWidget('kpi', '${k.id}')">&times;</button>
      </div>
      <div class="kpi-content">
        <div class="kpi-top">
          <span class="kpi-name">${k.title}</span>
          <div class="kpi-icon-badge ${k.color || 'blue'}">${k.icon || '📊'}</div>
        </div>
        <div class="kpi-main-number" style="color: ${k.color === 'red' ? '#ef4444' : (k.color === 'green' ? '#10b981' : 'inherit')}">
          ${k.formattedVal !== undefined ? k.formattedVal : '...'}
        </div>
        <div class="kpi-bottom">
          <span>Campo: <code>${k.field}</code></span>
          ${k.isRupture 
            ? `<span class="pill-badge s3" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5;">${k.rate ? k.rate + ' Ruptura' : 'Crítico'}</span>`
            : `<span class="pill-badge s3">${k.agg || 'SUM'}</span>`
          }
        </div>
      </div>
    `;

    slot.addEventListener('click', () => {
      openInspector('kpi', k.id);
    });

    // Drag-and-drop
    slot.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'kpi', id: k.id }));
      slot.classList.add('is-dragging');
    });
    slot.addEventListener('dragend', () => {
      slot.classList.remove('is-dragging');
      document.querySelectorAll('.canvas-slot').forEach(s => s.classList.remove('drag-over'));
    });
    slot.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      slot.classList.add('drag-over');
    });
    slot.addEventListener('dragleave', () => {
      slot.classList.remove('drag-over');
    });
    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('drag-over');
      try {
        const data = JSON.parse(e.dataTransfer.getData('text/plain'));
        if (data.type === 'kpi' && data.id !== k.id) {
          const fromIdx = state.widgets.kpis.findIndex(x => x.id === data.id);
          const toIdx = state.widgets.kpis.findIndex(x => x.id === k.id);
          if (fromIdx !== -1 && toIdx !== -1) {
            const [moved] = state.widgets.kpis.splice(fromIdx, 1);
            state.widgets.kpis.splice(toIdx, 0, moved);
            renderCanvas();
          }
        }
      } catch (err) {}
    });

    dom.kpiRowGrid.appendChild(slot);
  });
}

function renderCharts() {
  dom.chartsRowGrid.innerHTML = '';
  const total = state.widgets.charts.length;

  state.widgets.charts.forEach((c, idx) => {
    const slot = document.createElement('div');
    slot.className = `canvas-slot ${c.fullWidth ? 'full-width' : ''} ${state.editingWidget?.id === c.id ? 'editing' : ''}`;
    slot.dataset.widgetType = 'chart';
    slot.dataset.widgetId = c.id;
    slot.draggable = true;

    slot.innerHTML = `
      <div class="slot-top-toolbar" onclick="event.stopPropagation()">
        <span class="slot-drag-handle" title="Segure e arraste para reordenar posição">⠿</span>
        <button type="button" class="slot-btn" title="Mover para esquerda/cima" ${idx === 0 ? 'disabled' : ''} onclick="moveWidget('chart', '${c.id}', -1)">◀</button>
        <button type="button" class="slot-btn" title="Mover para direita/baixo" ${idx === total - 1 ? 'disabled' : ''} onclick="moveWidget('chart', '${c.id}', 1)">▶</button>
        <button type="button" class="slot-btn slot-btn-width" title="Alternar largura (50% ou 100% da linha)" onclick="toggleChartWidth('${c.id}')">${c.fullWidth ? '↔️ 100%' : '↔️ 50%'}</button>
        <button type="button" class="slot-btn" title="Configurar este Gráfico" onclick="openInspector('chart', '${c.id}')">⚙️</button>
        <button type="button" class="slot-btn danger" title="Excluir este Gráfico" onclick="deleteWidget('chart', '${c.id}')">&times;</button>
      </div>
      <div class="chart-content">
        <div class="chart-top-bar">
          <h3>${c.title}</h3>
          <span class="chart-sub-meta">${c.xDim} ➔ ${c.yMetric}</span>
        </div>
        <div class="chart-stage">
          <canvas id="cv_${c.id}"></canvas>
        </div>
      </div>
    `;

    slot.addEventListener('click', () => {
      openInspector('chart', c.id);
    });

    // Drag-and-drop
    slot.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'chart', id: c.id }));
      slot.classList.add('is-dragging');
    });
    slot.addEventListener('dragend', () => {
      slot.classList.remove('is-dragging');
      document.querySelectorAll('.canvas-slot').forEach(s => s.classList.remove('drag-over'));
    });
    slot.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      slot.classList.add('drag-over');
    });
    slot.addEventListener('dragleave', () => {
      slot.classList.remove('drag-over');
    });
    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('drag-over');
      try {
        const data = JSON.parse(e.dataTransfer.getData('text/plain'));
        if (data.type === 'chart' && data.id !== c.id) {
          const fromIdx = state.widgets.charts.findIndex(x => x.id === data.id);
          const toIdx = state.widgets.charts.findIndex(x => x.id === c.id);
          if (fromIdx !== -1 && toIdx !== -1) {
            const [moved] = state.widgets.charts.splice(fromIdx, 1);
            state.widgets.charts.splice(toIdx, 0, moved);
            renderCanvas();
          }
        }
      } catch (err) {}
    });

    dom.chartsRowGrid.appendChild(slot);

    setTimeout(() => {
      const canvasEl = document.getElementById(`cv_${c.id}`);
      if (canvasEl && c.chartData) {
        if (state.chartInstances.has(c.id)) {
          state.chartInstances.get(c.id).destroy();
        }

        const isLight = state.theme === 'clean-light';
        const textColor = isLight ? '#1e293b' : '#94a3b8';
        const gridColor = isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';

        const isHorizontal = c.type === 'horizontal_bar';
        const chartJsType = isHorizontal ? 'bar' : (c.type === 'area' ? 'line' : (c.type || 'bar'));
        const isRadial = ['doughnut', 'pie', 'radar', 'polarArea'].includes(chartJsType);

        const options = {
          responsive: true,
          maintainAspectRatio: false,
          indexAxis: isHorizontal ? 'y' : 'x',
          plugins: {
            legend: {
              labels: { color: textColor }
            }
          }
        };

        if (!isRadial) {
          options.scales = {
            x: { grid: { color: gridColor }, ticks: { color: textColor } },
            y: { grid: { color: gridColor }, ticks: { color: textColor } }
          };
        }

        const chartInstance = new Chart(canvasEl, {
          type: chartJsType,
          data: c.chartData,
          options
        });
        state.chartInstances.set(c.id, chartInstance);
      }
    }, 60);
  });
}

function renderTable() {
  dom.tableRowGrid.innerHTML = '';
  const table = state.widgets.table;
  if (!table) return;

  const slot = document.createElement('div');
  slot.className = `canvas-slot ${state.editingWidget?.id === table.id ? 'editing' : ''}`;
  slot.dataset.widgetType = 'table';
  slot.dataset.widgetId = table.id;

  const columns = table.columns || [];
  const rows = table.rows || [];

  let tableHtml = `
    <table class="canvas-table">
      <thead>
        <tr>
          <th>Status</th>
          ${columns.map(c => `<th>${c}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
  `;

  if (!rows || rows.length === 0) {
    tableHtml += `<tr><td colspan="${columns.length + 1}" style="text-align: center; color: var(--text-muted); padding: 24px;">Nenhum dado encontrado para as colunas selecionadas.</td></tr>`;
  } else {
    rows.slice(0, 15).forEach(r => {
      const isRup = r.is_rupture === 1 || r.is_rupture === true;
      tableHtml += `
        <tr>
          <td>${isRup ? '<span class="pill-badge s3" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5;">🔴 Ruptura</span>' : '<span class="pill-badge local">🟢 Normal</span>'}</td>
          ${columns.map(c => `<td>${r[c] ?? '-'}</td>`).join('')}
        </tr>
      `;
    });
  }

  tableHtml += `</tbody></table>`;

  slot.innerHTML = `
    <div class="slot-top-toolbar" onclick="event.stopPropagation()">
      <button type="button" class="slot-btn" title="Configurar Tabela" onclick="openInspector('table', '${table.id}')">⚙️</button>
      <button type="button" class="slot-btn danger" title="Excluir Tabela" onclick="deleteWidget('table', '${table.id}')">&times;</button>
    </div>
    <div class="table-content">
      <div class="table-top-bar">
        <h3>${table.title}</h3>
        <span class="chart-sub-meta">Mostrando ${rows.length} linhas</span>
      </div>
      <div class="table-scroll">
        ${tableHtml}
      </div>
    </div>
  `;

  slot.addEventListener('click', () => {
    openInspector('table', table.id);
  });

  dom.tableRowGrid.appendChild(slot);
}

window.deleteWidget = function(type, id) {
  if (type === 'kpi') {
    state.widgets.kpis = state.widgets.kpis.filter(k => k.id !== id);
  } else if (type === 'chart') {
    state.widgets.charts = state.widgets.charts.filter(c => c.id !== id);
  } else if (type === 'table') {
    state.widgets.table = null;
  }
  closeDrawer();
  renderCanvas();
};

// =========================================================================
// RIGHT-SIDE INSPECTOR DRAWER
// =========================================================================
function setupDrawerEvents() {
  dom.btnCloseDrawer.addEventListener('click', closeDrawer);
  dom.btnCancelDrawer.addEventListener('click', closeDrawer);
  dom.btnSaveDrawer.addEventListener('click', handleSaveDrawer);
}

function openInspector(type, id) {
  state.editingWidget = { type, id };
  dom.sideDrawer.classList.add('open');
  renderCanvas();

  const colNames = state.schema.columns.map(c => c.column_name);
  const measures = state.schema.measures.map(m => m.name);

  if (type === 'kpi') {
    const kpi = state.widgets.kpis.find(k => k.id === id);
    if (!kpi) return;
    dom.drawerTitle.innerHTML = `⚙️ Configurar KPI: <strong>${kpi.title}</strong>`;

    dom.drawerBody.innerHTML = `
      <div class="drawer-ai-box">
        <div style="font-size: 0.8rem; font-weight: 700; color: #c4b5fd;">✨ Ajustar Bloco com IA</div>
        <div class="drawer-ai-input-wrap">
          <input type="text" id="drw_ai_prompt" class="ctrl-input" style="flex: 1; font-size: 0.82rem;" placeholder="Ex: mude para média de venda, taxa de ruptura...">
          <button type="button" class="btn btn-ai" style="padding: 4px 10px; font-size: 0.78rem;" onclick="runDrawerAiPrompt('kpi', '${kpi.id}')">⚡ Aplicar</button>
        </div>
      </div>

      <div class="form-item">
        <label class="form-item-label">Título / Rótulo do KPI</label>
        <input type="text" id="drw_title" class="ctrl-input" value="${kpi.title || ''}">
      </div>

      <div class="form-item">
        <label class="form-item-label">Coluna de Dados (Lakehouse)</label>
        <select id="drw_field" class="ctrl-select">
          ${colNames.map(c => `
            <option value="${c}" ${c === kpi.field ? 'selected' : ''}>
              ${c} (${state.schema.columns.find(x => x.column_name === c)?.column_type || 'TYPE'})
            </option>
          `).join('')}
        </select>
      </div>

      <div class="form-item">
        <label class="form-item-label">Operação de Agregação</label>
        <select id="drw_agg" class="ctrl-select">
          <option value="SUM" ${kpi.agg === 'SUM' ? 'selected' : ''}>SOMA (SUM)</option>
          <option value="AVG" ${kpi.agg === 'AVG' ? 'selected' : ''}>MÉDIA (AVG)</option>
          <option value="COUNT" ${kpi.agg === 'COUNT' ? 'selected' : ''}>CONTAGEM (COUNT)</option>
          <option value="MAX" ${kpi.agg === 'MAX' ? 'selected' : ''}>MÁXIMO (MAX)</option>
          <option value="MIN" ${kpi.agg === 'MIN' ? 'selected' : ''}>MÍNIMO (MIN)</option>
        </select>
      </div>

      <div class="form-item">
        <label style="display: flex; align-items: center; gap: 8px; font-size: 0.85rem; font-weight: 600; cursor: pointer;">
          <input type="checkbox" id="drw_is_rupture" ${kpi.isRupture ? 'checked' : ''} onchange="toggleRuptureDrawer(this.checked)">
          ⚠️ Indicador de Ruptura / Alerta Crítico?
        </label>
      </div>

      <div id="drw_rupture_box" style="display: ${kpi.isRupture ? 'flex' : 'none'}; flex-direction: column; gap: 8px; background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.2); padding: 12px; border-radius: 8px;">
        <label class="form-item-label">Regra de Ruptura</label>
        <select id="drw_rupture_type" class="ctrl-select">
          <option value="stock_zero" ${kpi.ruptureType === 'stock_zero' ? 'selected' : ''}>Saldo de Estoque <= 0</option>
          <option value="alert_text" ${kpi.ruptureType === 'alert_text' ? 'selected' : ''}>Alerta do Sistema (alerta_estoque)</option>
          <option value="sales_gt_stock" ${kpi.ruptureType === 'sales_gt_stock' ? 'selected' : ''}>Vendas > Estoque</option>
          <option value="custom" ${kpi.ruptureType === 'custom' ? 'selected' : ''}>Expressão SQL Livre</option>
        </select>
        <input type="text" id="drw_custom_rule" class="ctrl-input" placeholder="Ex: estoque_saldo < 5" value="${kpi.customRule || ''}" style="display: ${kpi.ruptureType === 'custom' ? 'block' : 'none'};">
      </div>

      <div class="form-item">
        <label class="form-item-label">Formato de Exibição</label>
        <select id="drw_format" class="ctrl-select">
          <option value="number" ${kpi.format === 'number' ? 'selected' : ''}>Quantidade (1.234)</option>
          <option value="currency" ${kpi.format === 'currency' ? 'selected' : ''}>Moeda R$ (R$ 1.234,00)</option>
          <option value="percent" ${kpi.format === 'percent' ? 'selected' : ''}>Porcentagem (12.5%)</option>
        </select>
      </div>

      <div class="form-item">
        <label class="form-item-label">Cor do Card</label>
        <select id="drw_color" class="ctrl-select">
          <option value="blue" ${kpi.color === 'blue' ? 'selected' : ''}>🔵 Azul Corporativo</option>
          <option value="green" ${kpi.color === 'green' ? 'selected' : ''}>🟢 Verde Sucesso</option>
          <option value="red" ${kpi.color === 'red' ? 'selected' : ''}>🔴 Vermelho Ruptura</option>
          <option value="purple" ${kpi.color === 'purple' ? 'selected' : ''}>🟣 Roxo Executivo</option>
        </select>
      </div>
    `;

    document.getElementById('drw_rupture_type').addEventListener('change', (e) => {
      document.getElementById('drw_custom_rule').style.display = e.target.value === 'custom' ? 'block' : 'none';
    });
  } else if (type === 'chart') {
    const chart = state.widgets.charts.find(c => c.id === id);
    if (!chart) return;
    dom.drawerTitle.innerHTML = `⚙️ Configurar Gráfico: <strong>${chart.title}</strong>`;

    dom.drawerBody.innerHTML = `
      <div class="drawer-ai-box">
        <div style="font-size: 0.8rem; font-weight: 700; color: #c4b5fd;">✨ Ajustar Gráfico com IA</div>
        <div class="drawer-ai-input-wrap">
          <input type="text" id="drw_ai_prompt" class="ctrl-input" style="flex: 1; font-size: 0.82rem;" placeholder="Ex: ranking horizontal top 5, rosca por produto...">
          <button type="button" class="btn btn-ai" style="padding: 4px 10px; font-size: 0.78rem;" onclick="runDrawerAiPrompt('chart', '${chart.id}')">⚡ Aplicar</button>
        </div>
      </div>

      <div class="form-item">
        <label class="form-item-label">Título do Gráfico</label>
        <input type="text" id="drw_chart_title" class="ctrl-input" value="${chart.title || ''}">
      </div>

      <div class="form-item">
        <label class="form-item-label">Tipo de Gráfico</label>
        <select id="drw_chart_type" class="ctrl-select">
          <option value="bar" ${chart.type === 'bar' ? 'selected' : ''}>📊 Barras Verticais</option>
          <option value="horizontal_bar" ${chart.type === 'horizontal_bar' ? 'selected' : ''}>📊 Barras Horizontais / Ranking</option>
          <option value="line" ${chart.type === 'line' ? 'selected' : ''}>📈 Linhas / Tendência</option>
          <option value="area" ${chart.type === 'area' ? 'selected' : ''}>🌊 Área Preenchida</option>
          <option value="doughnut" ${chart.type === 'doughnut' ? 'selected' : ''}>🍩 Rosca / Donut</option>
          <option value="pie" ${chart.type === 'pie' ? 'selected' : ''}>🥧 Pizza</option>
          <option value="polarArea" ${chart.type === 'polarArea' ? 'selected' : ''}>🎯 Área Polar (Polar Area)</option>
          <option value="radar" ${chart.type === 'radar' ? 'selected' : ''}>🕸️ Radar</option>
          <option value="scatter" ${chart.type === 'scatter' ? 'selected' : ''}>🔵 Dispersão (Scatter)</option>
        </select>
      </div>

      <div class="form-item">
        <label class="form-item-label">Eixo X (Dimensão / Categorias)</label>
        <select id="drw_chart_x" class="ctrl-select">
          ${colNames.map(c => `
            <option value="${c}" ${c === chart.xDim ? 'selected' : ''}>
              ${c} (${state.schema.columns.find(x => x.column_name === c)?.column_type || 'TYPE'})
            </option>
          `).join('')}
        </select>
      </div>

      <div class="form-item">
        <label class="form-item-label">Eixo Y (Métrica Principal)</label>
        <select id="drw_chart_y" class="ctrl-select">
          ${measures.map(c => `
            <option value="${c}" ${c === chart.yMetric ? 'selected' : ''}>${c}</option>
          `).join('')}
        </select>
      </div>

      <div class="form-item">
        <label class="form-item-label">Segunda Métrica (Opcional - Ex: Comparar Venda x Estoque)</label>
        <select id="drw_chart_y2" class="ctrl-select">
          <option value="">-- Nenhuma (Métrica Única) --</option>
          ${measures.map(c => `
            <option value="${c}" ${c === chart.yMetric2 ? 'selected' : ''}>${c}</option>
          `).join('')}
        </select>
      </div>

      <div class="form-item">
        <label class="form-item-label">Quantidade Máxima de Itens</label>
        <select id="drw_chart_limit" class="ctrl-select">
          <option value="5" ${chart.limit === 5 ? 'selected' : ''}>Top 5</option>
          <option value="10" ${chart.limit === 10 ? 'selected' : ''}>Top 10</option>
          <option value="20" ${chart.limit === 20 ? 'selected' : ''}>Top 20</option>
        </select>
      </div>
    `;
  } else if (type === 'table') {
    const table = state.widgets.table;
    if (!table) return;
    dom.drawerTitle.innerHTML = `⚙️ Configurar Tabela Analítica`;

    dom.drawerBody.innerHTML = `
      <div class="drawer-ai-box">
        <div style="font-size: 0.8rem; font-weight: 700; color: #c4b5fd;">✨ Ajustar Tabela com IA</div>
        <div class="drawer-ai-input-wrap">
          <input type="text" id="drw_ai_prompt" class="ctrl-input" style="flex: 1; font-size: 0.82rem;" placeholder="Ex: selecione apenas produto e saldo ordenado por estoque...">
          <button type="button" class="btn btn-ai" style="padding: 4px 10px; font-size: 0.78rem;" onclick="runDrawerAiPrompt('table', '${table.id}')">⚡ Aplicar</button>
        </div>
      </div>

      <div class="form-item">
        <label class="form-item-label">Título da Tabela</label>
        <input type="text" id="drw_table_title" class="ctrl-input" value="${table.title || ''}">
      </div>

      <div class="form-item">
        <label class="form-item-label">Colunas Visíveis no Grid</label>
        <div style="display: flex; flex-direction: column; gap: 6px; max-height: 160px; overflow-y: auto; background: var(--bg-card); padding: 10px; border-radius: 8px; border: 1px solid var(--border);">
          ${colNames.map(c => `
            <label style="display: flex; align-items: center; gap: 8px; font-size: 0.82rem; cursor: pointer;">
              <input type="checkbox" name="table_col_checkbox" value="${c}" ${table.columns.includes(c) ? 'checked' : ''}>
              ${c}
            </label>
          `).join('')}
        </div>
      </div>

      <div class="form-item">
        <label class="form-item-label">Coluna de Ordenação</label>
        <select id="drw_table_sort" class="ctrl-select">
          ${colNames.map(c => `
            <option value="${c}" ${c === table.sortCol ? 'selected' : ''}>${c}</option>
          `).join('')}
        </select>
      </div>

      <div class="form-item">
        <label class="form-item-label">Coluna para Indicador de Ruptura (Vermelho quando <= 0)</label>
        <select id="drw_table_rup" class="ctrl-select">
          ${colNames.map(c => `
            <option value="${c}" ${c === table.ruptureCol ? 'selected' : ''}>${c}</option>
          `).join('')}
        </select>
      </div>
    `;
  }
}

window.toggleRuptureDrawer = (isChecked) => {
  document.getElementById('drw_rupture_box').style.display = isChecked ? 'flex' : 'none';
};

function closeDrawer() {
  dom.sideDrawer.classList.remove('open');
  state.editingWidget = null;
  renderCanvas();
}

async function handleSaveDrawer() {
  if (!state.editingWidget) return;
  const { type, id } = state.editingWidget;

  dom.btnSaveDrawer.disabled = true;
  dom.btnSaveDrawer.textContent = 'Salvando e Atualizando...';

  if (type === 'kpi') {
    const kpi = state.widgets.kpis.find(k => k.id === id);
    if (kpi) {
      kpi.title = document.getElementById('drw_title').value.trim() || kpi.title;
      kpi.field = document.getElementById('drw_field').value;
      kpi.agg = document.getElementById('drw_agg').value;
      kpi.isRupture = document.getElementById('drw_is_rupture').checked;
      kpi.ruptureType = document.getElementById('drw_rupture_type').value;
      kpi.customRule = document.getElementById('drw_custom_rule').value.trim();
      kpi.format = document.getElementById('drw_format').value;
      kpi.color = document.getElementById('drw_color').value;
      await refreshWidget('kpi', id);
    }
  } else if (type === 'chart') {
    const chart = state.widgets.charts.find(c => c.id === id);
    if (chart) {
      chart.title = document.getElementById('drw_chart_title').value.trim() || chart.title;
      chart.type = document.getElementById('drw_chart_type').value;
      chart.xDim = document.getElementById('drw_chart_x').value;
      chart.yMetric = document.getElementById('drw_chart_y').value;
      chart.yMetric2 = document.getElementById('drw_chart_y2').value || null;
      chart.limit = parseInt(document.getElementById('drw_chart_limit').value) || 10;
      await refreshWidget('chart', id);
    }
  } else if (type === 'table') {
    const table = state.widgets.table;
    if (table) {
      table.title = document.getElementById('drw_table_title').value.trim() || table.title;
      table.columns = Array.from(document.querySelectorAll('input[name="table_col_checkbox"]:checked')).map(cb => cb.value);
      table.sortCol = document.getElementById('drw_table_sort').value;
      table.ruptureCol = document.getElementById('drw_table_rup').value;
      await refreshWidget('table', id);
    }
  }

  dom.btnSaveDrawer.disabled = false;
  dom.btnSaveDrawer.textContent = 'Salvar e Atualizar Div';
  closeDrawer();
}

// =========================================================================
// EXPORT STANDALONE HTML
// =========================================================================
window.closeExportModal = () => dom.exportModal.classList.remove('open');

async function handleExportStandaloneHtml() {
  const title = dom.exportTitle.value.trim() || 'Dashboard Executivo - DV Dash';
  const btn = dom.btnDoExport;

  btn.disabled = true;
  btn.textContent = 'Compilando HTML Standalone...';

  try {
    const res = await fetch('/api/export/standalone-html', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        theme: state.theme,
        sourcePath: state.activeSource,
        calculatedFields: state.calculatedFields || [],
        layout: state.layoutPreset,
        widgetsData: {
          filters: state.widgets.filters || [],
          kpis: state.widgets.kpis,
          charts: state.widgets.charts,
          chart1: state.widgets.charts[0] || null,
          chart2: state.widgets.charts[1] || null,
          table: state.widgets.table,
          sectionOrder: state.sectionOrder || ['kpis', 'charts', 'table']
        }
      })
    });
    const data = await res.json();
    if (data.success) {
      dom.exportFeedbackBox.style.display = 'block';
      dom.exportFeedbackBox.innerHTML = `
        ✅ <strong>Dashboard HTML Standalone Gerado com Sucesso!</strong><br>
        <div style="margin-top: 8px; display: flex; gap: 8px;">
          <a href="${data.url}" target="_blank" class="btn btn-secondary" style="text-decoration: none;">↗️ Abrir em Nova Aba</a>
          <button class="btn btn-primary" onclick="downloadExportFile('${data.filename}', \`${encodeURIComponent(data.html)}\`)">📥 Baixar Arquivo .html</button>
        </div>
      `;
    } else {
      alert('Erro ao exportar: ' + data.error);
    }
  } catch (err) {
    alert('Falha: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Gerar e Baixar Arquivo .html';
  }
}

window.downloadExportFile = function(filename, encodedContent) {
  const content = decodeURIComponent(encodedContent);
  const blob = new Blob([content], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
};

// =========================================================================
// AI PROMPT & CALCULATED FIELDS HELPERS
// =========================================================================

// Toast Notification
window.showToast = function(msg, type = 'info') {
  const t = dom.studioToast || document.getElementById('studioToast');
  if (!t) return;
  const icon = type === 'success' ? '✅' : (type === 'error' ? '❌' : 'ℹ️');
  t.innerHTML = `<span>${icon}</span> <span>${msg}</span>`;
  t.classList.add('show');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    t.classList.remove('show');
  }, 4500);
};

// Prompt directly inside Inspector Drawer
window.runDrawerAiPrompt = async function(type, id) {
  const promptInput = document.getElementById('drw_ai_prompt');
  if (!promptInput) return;
  const prompt = promptInput.value.trim();
  if (!prompt) return;

  promptInput.disabled = true;

  try {
    const res = await fetch('/api/ai/generate-widget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        sourcePath: state.activeSource,
        calculatedFields: state.calculatedFields || [],
        aiConfig: state.aiConfig
      })
    });
    const data = await res.json();
    if (data.success && data.widgetConfig) {
      const cfg = data.widgetConfig;
      if (type === 'kpi') {
        const kpi = state.widgets.kpis.find(k => k.id === id);
        if (kpi) {
          kpi.title = cfg.title || kpi.title;
          kpi.field = cfg.field || kpi.field;
          kpi.isRupture = cfg.isRupture !== undefined ? cfg.isRupture : kpi.isRupture;
          kpi.color = cfg.color || kpi.color;
          kpi.format = cfg.format || kpi.format;
          await refreshWidget('kpi', id);
          openInspector('kpi', id);
        }
      } else if (type === 'chart') {
        const chart = state.widgets.charts.find(c => c.id === id);
        if (chart) {
          chart.title = cfg.title || chart.title;
          chart.type = cfg.type || chart.type;
          chart.xDim = cfg.xDim || chart.xDim;
          chart.yMetric = cfg.yMetric || chart.yMetric;
          if (cfg.yMetric2) chart.yMetric2 = cfg.yMetric2;
          await refreshWidget('chart', id);
          openInspector('chart', id);
        }
      } else if (type === 'table') {
        const table = state.widgets.table;
        if (table) {
          if (cfg.columns) table.columns = cfg.columns;
          if (cfg.sortCol) table.sortCol = cfg.sortCol;
          if (cfg.ruptureCol) table.ruptureCol = cfg.ruptureCol;
          await refreshWidget('table', id);
          openInspector('table', id);
        }
      }
      showToast(data.explanation || '✨ Bloco ajustado com IA!', 'success');
    } else {
      showToast('Não foi possível ajustar com este comando: ' + (data.error || ''), 'error');
    }
  } catch (err) {
    showToast('Falha: ' + err.message, 'error');
  } finally {
    promptInput.disabled = false;
  }
};

// Canvas AI Prompt Bar (Dual Mode: Full Dashboard vs Single Widget)
window.setAiPromptMode = function(mode) {
  state.aiMode = mode === 'single_widget' ? 'single_widget' : 'full_dash';
  document.querySelectorAll('.ai-mode-pill[data-ai-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.aiMode === state.aiMode);
  });
  const input = dom.canvasAiPromptInput;
  const btn = dom.btnRunCanvasAiPrompt;
  if (state.aiMode === 'full_dash') {
    if (input) input.placeholder = "Descreva o dashboard completo com Chart.js que deseja gerar (clique nos campos à esquerda para inserir)... Ex: 'Monte um dash de vendas e ruptura por categoria com filtro de categoria e alerta_estoque'";
    if (btn) btn.innerHTML = '⚡ Gerar Dash com IA';
  } else {
    if (input) input.placeholder = "Descreva UM gráfico, KPI, tabela, filtro ou campo calculado... Ex: 'gráfico de rosca top 5 por venda', 'filtro por categoria', 'campo calculado giro = qt_venda / estoque_inicial'";
    if (btn) btn.innerHTML = '⚡ Criar Bloco com IA';
  }
};

async function runCanvasAiPrompt() {
  const input = dom.canvasAiPromptInput;
  if (!input) return;
  const prompt = input.value.trim();
  if (!prompt && state.aiMode !== 'full_dash') {
    showToast('Descreva o gráfico ou bloco que deseja criar.', 'error');
    return;
  }

  dom.btnRunCanvasAiPrompt.disabled = true;
  dom.btnRunCanvasAiPrompt.innerHTML = '⚡ Gerando com IA...';

  try {
    if (state.aiMode === 'full_dash') {
      const res = await fetch('/api/ai/generate-dashboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt || 'Monte um dashboard executivo completo usando os principais campos desta fonte.',
          sourcePath: state.activeSource,
          calculatedFields: state.calculatedFields || [],
          aiConfig: state.aiConfig,
          previousHtml: state.generatedAiDash?.html || '',
          theme: state.theme
        })
      });
      const data = await res.json();
      if (data.needsApiKey) {
        const banner = document.getElementById('sessionAiBanner');
        const keyInput = document.getElementById('quickAiKey');
        if (banner) banner.style.display = 'flex';
        if (keyInput) {
          keyInput.focus();
          keyInput.style.borderColor = '#f59e0b';
        }
        showToast('🔑 Informe seu Modelo e API Key na barra acima para gerar o HTML com IA!', 'error');
        return;
      }
      if (!data.success || !data.dashboard) {
        showToast('❌ ' + (data.error || 'Erro ao gerar dashboard'), 'error');
        return;
      }

      state.chartInstances.forEach(c => c.destroy());
      state.chartInstances.clear();
      state.activeFilters = {};
      state.widgets.kpis = data.dashboard.kpis || [];
      state.widgets.charts = data.dashboard.charts || [];
      state.widgets.table = data.dashboard.table || null;
      state.widgets.filters = data.dashboard.filters || [];
      if (data.title && dom.exportTitle) dom.exportTitle.value = data.title;

      state.generatedAiDash = {
        html: data.html,
        filename: data.filename,
        url: data.url,
        title: data.title,
        explanation: data.explanation,
        dataPayload: data.dataPayload,
        model: data.model
      };
      state.viewMode = 'ai_html';

      await hydrateAllFilterOptions();
      renderAiHtmlStage();
      renderCanvas();
      showToast(`✅ ${data.explanation || 'Dashboard HTML gerado com IA!'} (${data.model || 'IA'})`, 'success');
      input.value = '';
      input.placeholder = 'Peça ajustes neste HTML gerado... Ex: "mude o gráfico 1 para barras horizontais e destaque rupturas em vermelho"';
      return;
    }

    // Single Widget Mode
    const res = await fetch('/api/ai/generate-widget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        sourcePath: state.activeSource,
        calculatedFields: state.calculatedFields || [],
        aiConfig: state.aiConfig
      })
    });
    const data = await res.json();
    if (!data.success) {
      showToast('❌ ' + (data.error || 'Não foi possível interpretar o prompt'), 'error');
      return;
    }

    if (data.action === 'add_calc_field' && data.calcField) {
      saveCalculatedFieldDirectly(data.calcField.name, data.calcField.formula, data.calcField.label);
      showToast(data.explanation || `✨ Campo calculado criado: ${data.calcField.name}`, 'success');
      input.value = '';
      return;
    }

    if (data.action === 'add_filter' && data.filterConfig) {
      await addFilterToDashboard(data.filterConfig.field, data.filterConfig.label);
      showToast(data.explanation || `🔍 Filtro adicionado: ${data.filterConfig.field}`, 'success');
      input.value = '';
      return;
    }

    if (data.action === 'add_widget' && data.widgetConfig) {
      const cfg = data.widgetConfig;
      if (data.widgetType === 'kpi') {
        state.widgets.kpis.push(cfg);
        renderCanvas();
        await refreshWidget('kpi', cfg.id);
        renderCanvas();
      } else if (data.widgetType === 'chart') {
        state.widgets.charts.push(cfg);
        renderCanvas();
        await refreshWidget('chart', cfg.id);
        renderCanvas();
      } else if (data.widgetType === 'table') {
        state.widgets.table = cfg;
        renderCanvas();
        await refreshWidget('table', cfg.id);
        renderCanvas();
      }
      showToast(data.explanation || '✨ Novo bloco adicionado ao Canvas!', 'success');
      input.value = '';
    }
  } catch (err) {
    showToast('❌ Erro: ' + err.message, 'error');
  } finally {
    dom.btnRunCanvasAiPrompt.disabled = false;
    setAiPromptMode(state.aiMode);
  }
}

// =========================================================================
// CALCULATED FIELD MODAL & DUCKDB SQL FORMULA ENGINE
// =========================================================================
window.openCalcModal = function() {
  if (!requireActiveSource('criar campo calculado')) return;
  dom.calcModal.classList.add('open');
  dom.calcTestResultBox.style.display = 'none';
  dom.calcTestStatus.textContent = '';
  renderCalcModalChips();
  renderCalcFieldsList();
};

window.closeCalcModal = function() {
  dom.calcModal.classList.remove('open');
};

function renderCalcModalChips() {
  const container = dom.calcModalChips;
  if (!container) return;
  container.innerHTML = '';
  state.schema.columns.forEach(col => {
    const chip = document.createElement('span');
    chip.className = 'schema-chip';
    chip.style.cursor = 'pointer';
    chip.innerHTML = `<code>${col.column_name}</code>`;
    chip.title = 'Clique para inserir esta coluna na fórmula';
    chip.onclick = () => {
      insertIntoFormula(`"${col.column_name}"`);
    };
    container.appendChild(chip);
  });
}

function insertIntoFormula(text) {
  const textarea = dom.calcFieldFormula;
  const start = textarea.selectionStart || textarea.value.length;
  const end = textarea.selectionEnd || textarea.value.length;
  const val = textarea.value;
  textarea.value = val.substring(0, start) + text + val.substring(end);
  textarea.focus();
  textarea.selectionStart = textarea.selectionEnd = start + text.length;
}

window.applyCalcTemplate = function(tpl) {
  const salesCol = state.schema.columns.find(c => ['qt_venda', 'venda', 'total_amount'].some(k => c.column_name.toLowerCase().includes(k)))?.column_name || state.schema.columns[0]?.column_name || 'qt_venda';
  const stockCol = state.schema.columns.find(c => ['saldo', 'estoque_saldo', 'estoque'].some(k => c.column_name.toLowerCase().includes(k)))?.column_name || state.schema.columns[1]?.column_name || 'estoque_saldo';
  const initStock = state.schema.columns.find(c => c.column_name.toLowerCase().includes('inicial'))?.column_name || stockCol;

  if (tpl === 'giro') {
    dom.calcFieldName.value = 'giro_estoque';
    dom.calcFieldFormula.value = `ROUND(COALESCE(TRY_CAST("${salesCol}" AS DOUBLE) / NULLIF(TRY_CAST("${initStock}" AS DOUBLE), 0), 0), 2)`;
  } else if (tpl === 'cobertura') {
    dom.calcFieldName.value = 'cobertura_dias';
    dom.calcFieldFormula.value = `ROUND(COALESCE(TRY_CAST("${stockCol}" AS DOUBLE) / NULLIF(TRY_CAST("${salesCol}" AS DOUBLE) / 30.0, 0), 0), 1)`;
  } else if (tpl === 'margem') {
    dom.calcFieldName.value = 'margem_lucro';
    dom.calcFieldFormula.value = `ROUND(COALESCE((TRY_CAST("${salesCol}" AS DOUBLE) - 10) / NULLIF(TRY_CAST("${salesCol}" AS DOUBLE), 0) * 100, 0), 1)`;
  }
};

async function testFormula() {
  const name = dom.calcFieldName.value.trim() || 'col_calc_test';
  const formula = dom.calcFieldFormula.value.trim();
  if (!formula) {
    alert('Digite uma fórmula SQL para testar.');
    return;
  }

  dom.btnTestFormula.disabled = true;
  dom.calcTestStatus.textContent = '⏳ Executando DuckDB no Lakehouse...';
  dom.calcTestResultBox.style.display = 'none';

  try {
    const res = await fetch('/api/lake/validate-formula', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourcePath: state.activeSource,
        name,
        formula,
        calculatedFields: state.calculatedFields || []
      })
    });
    const data = await res.json();
    if (data.success) {
      dom.calcTestStatus.innerHTML = '<span style="color: #10b981; font-weight: 600;">✅ Fórmula Válida!</span>';
      dom.calcTestResultBox.style.display = 'block';
      dom.calcTestResultBox.innerHTML = `
        <span style="color: var(--text-muted); font-size: 0.75rem;">Amostra calculada das primeiras 3 linhas:</span><br>
        <strong style="color: #6ee7b7;">${JSON.stringify(data.sampleValues)}</strong>
      `;
    } else {
      dom.calcTestStatus.innerHTML = '<span style="color: #ef4444; font-weight: 600;">❌ Erro de Sintaxe</span>';
      dom.calcTestResultBox.style.display = 'block';
      dom.calcTestResultBox.innerHTML = `<span style="color: #fca5a5;">${data.error}</span>`;
    }
  } catch (err) {
    dom.calcTestStatus.innerHTML = `<span style="color: #ef4444;">Erro de conexão: ${err.message}</span>`;
  } finally {
    dom.btnTestFormula.disabled = false;
  }
}

function saveCalculatedFieldDirectly(name, formula, label) {
  name = (name || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!name || !formula) return;

  const existingIdx = state.calculatedFields.findIndex(f => f.name === name);
  if (existingIdx >= 0) {
    state.calculatedFields[existingIdx] = { name, formula, label: label || name };
  } else {
    state.calculatedFields.push({ name, formula, label: label || name });
  }

  if (!state.schema.columns.find(c => c.column_name === name)) {
    state.schema.columns.push({ column_name: name, column_type: 'DOUBLE' });
    state.schema.measures.push({ name, type: 'DOUBLE', role: 'measure', label: `🔢 ${name}` });
  }

  renderSchemaChips();
  renderCalcFieldsList();
  renderFieldsPanel();
  refreshAllWidgets();
}

async function handleSaveCalcField() {
  const name = dom.calcFieldName.value.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const formula = dom.calcFieldFormula.value.trim();

  if (!name) {
    alert('Informe o nome da coluna calculada.');
    return;
  }
  if (!formula) {
    alert('Informe a expressão / fórmula SQL.');
    return;
  }

  dom.btnSaveCalcField.disabled = true;
  dom.btnSaveCalcField.textContent = 'Validando e Salvando...';

  try {
    const res = await fetch('/api/lake/validate-formula', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourcePath: state.activeSource,
        name,
        formula,
        calculatedFields: state.calculatedFields || []
      })
    });
    const data = await res.json();
    if (!data.success) {
      alert('Erro na fórmula: ' + data.error);
      dom.btnSaveCalcField.disabled = false;
      dom.btnSaveCalcField.textContent = '💾 Salvar Campo Calculado';
      return;
    }

    saveCalculatedFieldDirectly(name, formula, name);
    showToast(`✅ Campo Calculado "${name}" salvo com sucesso!`, 'success');
    closeCalcModal();
    dom.calcFieldName.value = '';
    dom.calcFieldFormula.value = '';
  } catch (err) {
    alert('Falha ao salvar: ' + err.message);
  } finally {
    dom.btnSaveCalcField.disabled = false;
    dom.btnSaveCalcField.textContent = '💾 Salvar Campo Calculado';
  }
}

function renderCalcFieldsList() {
  const list = dom.calcFieldsList;
  if (!list) return;
  list.innerHTML = '';

  if (state.calculatedFields.length === 0) {
    list.innerHTML = '<span style="color: var(--text-muted); font-size: 0.8rem;">Nenhum campo calculado criado ainda.</span>';
    return;
  }

  state.calculatedFields.forEach(cf => {
    const item = document.createElement('div');
    item.className = 'calc-field-item';
    item.innerHTML = `
      <div>
        <strong>${cf.name}</strong> <code>= ${cf.formula.length > 40 ? cf.formula.substring(0, 40) + '...' : cf.formula}</code>
      </div>
      <button class="calc-field-remove" title="Excluir campo calculado" onclick="deleteCalculatedField('${cf.name}')">&times;</button>
    `;
    list.appendChild(item);
  });
}

function renderSchemaChips() {
  if (state.schema && state.schema.columns) {
    renderSchemaPreview(state.schema);
  }
}

window.deleteCalculatedField = function(name) {
  state.calculatedFields = state.calculatedFields.filter(f => f.name !== name);
  state.schema.columns = state.schema.columns.filter(c => c.column_name !== name);
  state.schema.measures = state.schema.measures.filter(m => m.name !== name);
  renderSchemaChips();
  renderCalcFieldsList();
  renderFieldsPanel();
  showToast(`Campo "${name}" removido.`, 'info');
  refreshAllWidgets();
};


// =========================================================================
// METADATA SCHEMA PREVIEW TOGGLE (STEP 1)
// =========================================================================
window.toggleAiMetadataJson = function() {
  const box = document.getElementById('aiMetadataPreviewBox');
  if (!box) return;
  const show = box.style.display === 'none';
  box.style.display = show ? 'block' : 'none';
  if (show && state.schema?.aiMetadata) {
    box.textContent = JSON.stringify(state.schema.aiMetadata, null, 2);
  }
};

// =========================================================================
// EXTERNAL AI CONTEXT GENERATOR & PASTE READY HTML FLOW
// =========================================================================
function buildExternalAiContextPrompt() {
  const sourcePath = state.activeSource || state.schema?.officialSource || '';
  const meta = state.schema?.aiMetadata || {
    officialSource: sourcePath,
    totalRows: state.schema?.totalRows || 0,
    columns: (state.schema?.columns || []).map(c => ({ name: c.column_name, type: c.column_type }))
  };
  const enrichedMeta = {
    ...meta,
    officialSource: sourcePath,
    calculatedFields: (state.calculatedFields || []).map(cf => ({ name: cf.name, formula: cf.formula }))
  };

  const goal = (document.getElementById('extAiCustomGoal')?.value || '').trim();
  const themeKey = document.getElementById('extAiThemeSelect')?.value || state.theme || 'dark-executive';
  const themeDescriptions = {
    'dark-executive': 'Dark Executive (fundo #0b0f19, cards #131b2e com borda sutil rgba(255,255,255,0.08), texto #f1f5f9, acentos azul #3b82f6 / esmeralda #10b981 / vermelho #ef4444)',
    'clean-light': 'Clean Light corporativo minimalista (fundo #f8fafc, cards #ffffff com borda #e2e8f0, texto #0f172a, acentos azul #2563eb)',
    'cyber-neon': 'Cyber Neon (fundo #070913, cards #11162a, acentos violeta #8b5cf6 e ciano #06b6d4)',
    'emerald-slate': 'Emerald Finance (fundo #061412, cards #0d221e, acentos verde esmeralda #10b981 e dourado #f59e0b)'
  };

  return `Você é um Engenheiro de BI & Frontend especialista em Dashboards HTML executivos com Chart.js v4.

CONTEXTO DA FONTE OFICIAL (DV DASH LAKEHOUSE):
- Caminho oficial da fonte (Parquet / S3): "${sourcePath}"
- Total de registros na fonte: ${(enrichedMeta.totalRows || 0).toLocaleString('pt-BR')}
- Metadados / Schema exato (use EXCLUSIVAMENTE estas colunas — não invente nomes de campos):
${JSON.stringify(enrichedMeta, null, 2)}

${goal ? `OBJETIVO DO DASHBOARD:\n${goal}\n` : 'OBJETIVO DO DASHBOARD:\nCrie um dashboard executivo completo com KPIs no topo, filtros interativos, gráficos em Chart.js v4 e tabela analítica detalhada usando as principais dimensões e métricas do schema acima.\n'}
ESTILO VISUAL:
- Tema: ${themeDescriptions[themeKey] || themeDescriptions['dark-executive']}
- Layout moderno, responsivo, tipografia limpa e legível.

CONTRATO TÉCNICO OBRIGATÓRIO PARA CONEXÃO COM DADOS REAIS + GOVERNANÇA (RLS) NO DV DASH:
1. Retorne UM ÚNICO arquivo HTML completo e auto-contido (\`<!DOCTYPE html>...\`), pronto para colar diretamente no DV Dash.
2. Carregue Chart.js v4 via CDN: \`<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>\`.
3. LEITURA DOS DADOS REAIS (NÃO CHUTE NÚMEROS FIXOS):
   - Ao colar este HTML no DV Dash, o motor DuckDB injeta automaticamente a variável global \`window.DV_DATA\` (um array de objetos JSON contendo as linhas reais da fonte, já filtradas pelas regras de Row-Level Security / RLS do usuário autenticado).
   - Use \`const ROWS = Array.isArray(window.DV_DATA) ? window.DV_DATA : [];\` no início do seu script para calcular todos os KPIs, popular os \`<select>\` de filtros interativos, agregar os dados dos gráficos Chart.js e preencher a tabela detalhada.
   - Trate valores numéricos com \`Number(row[col]) || 0\` e strings com \`String(row[col] ?? '')\`.
   - Ao trocar qualquer filtro interativo na tela, recalcule KPIs, atualize/recrie as instâncias Chart.js (chamando \`.destroy()\` antes de recriar) e atualize a tabela.
4. Exiba no cabeçalho ou rodapé a fonte oficial usando o placeholder \`{{OFFICIAL_SOURCE}}\` (ou \`window.DV_OFFICIAL_SOURCE\`), que o DV Dash substitui automaticamente.
5. Entregue apenas o código HTML completo pronto para copiar e colar.`;
}

window.openExternalAiModal = function(initialTab = 'context') {
  if (!requireActiveSource('gerar contexto ou colar HTML pronto')) return;
  const modal = document.getElementById('externalAiModal');
  if (!modal) return;

  const srcLbl = document.getElementById('extAiSourceLabel');
  const statsLbl = document.getElementById('extAiSourceStats');
  if (srcLbl) srcLbl.textContent = state.activeSource || '-';
  if (statsLbl && state.schema) {
    statsLbl.textContent = `(${(state.schema.totalRows || 0).toLocaleString('pt-BR')} linhas • ${(state.schema.columns || []).length} colunas)`;
  }

  const themeSel = document.getElementById('extAiThemeSelect');
  if (themeSel && state.theme) themeSel.value = state.theme;

  refreshExternalAiContext();
  switchExternalAiTab(initialTab);
  modal.classList.add('open');
};

window.closeExternalAiModal = function() {
  const modal = document.getElementById('externalAiModal');
  if (modal) modal.classList.remove('open');
};

window.switchExternalAiTab = function(tab) {
  const isContext = tab !== 'paste';
  const paneCtx = document.getElementById('extAiPaneContext');
  const panePaste = document.getElementById('extAiPanePaste');
  const btnCtx = document.getElementById('extAiTabBtnContext');
  const btnPaste = document.getElementById('extAiTabBtnPaste');
  const footCtx = document.getElementById('extAiFootContext');
  const footPaste = document.getElementById('extAiFootPaste');

  if (paneCtx) paneCtx.style.display = isContext ? 'flex' : 'none';
  if (panePaste) panePaste.style.display = isContext ? 'none' : 'flex';
  if (footCtx) footCtx.style.display = isContext ? 'flex' : 'none';
  if (footPaste) footPaste.style.display = isContext ? 'none' : 'flex';

  if (btnCtx) {
    btnCtx.className = isContext ? 'btn btn-ai' : 'btn btn-secondary';
  }
  if (btnPaste) {
    btnPaste.className = isContext ? 'btn btn-secondary' : 'btn btn-ai';
  }
  if (!isContext) {
    setTimeout(() => document.getElementById('extAiHtmlInput')?.focus(), 50);
  }
};

window.refreshExternalAiContext = function() {
  const box = document.getElementById('extAiContextText');
  const countEl = document.getElementById('extAiCharCount');
  if (!box) return;
  const promptText = buildExternalAiContextPrompt();
  box.value = promptText;
  if (countEl) {
    countEl.textContent = `${promptText.length.toLocaleString('pt-BR')} caracteres (~${Math.ceil(promptText.length / 4).toLocaleString('pt-BR')} tokens)`;
  }
};

window.copyExternalAiContext = async function() {
  const box = document.getElementById('extAiContextText');
  const text = box?.value || '';
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast('📋 Contexto copiado! Cole na sua IA externa (Gemini, ChatGPT, Claude) e traga o HTML pronto.', 'success');
  } catch {
    if (box) {
      box.select();
      document.execCommand('copy');
      showToast('📋 Contexto selecionado e copiado!', 'success');
    }
  }
};

window.loadPastedExternalHtml = async function() {
  const htmlInput = document.getElementById('extAiHtmlInput');
  const titleInput = document.getElementById('extAiDashTitle');
  const injectChk = document.getElementById('chkExtAiInjectData');
  const btn = document.getElementById('btnLoadExternalHtml');

  const rawHtml = (htmlInput?.value || '').trim();
  if (!rawHtml || !rawHtml.includes('<')) {
    showToast('Cole um código HTML válido antes de carregar.', 'error');
    htmlInput?.focus();
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Carregando & Injetando Dados...';
  }

  try {
    const res = await fetch('/api/dash/import-external-html', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html: rawHtml,
        title: (titleInput?.value || '').trim(),
        sourcePath: state.activeSource,
        calculatedFields: state.calculatedFields || [],
        injectData: injectChk ? injectChk.checked : true
      })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao importar HTML');

    state.generatedAiDash = {
      title: data.title,
      model: data.injectedData ? `IA Externa (+ ${data.rowCount.toLocaleString('pt-BR')} linhas DuckDB)` : 'HTML Externo (Puro)',
      filename: data.filename,
      url: data.url,
      html: data.html,
      dataPayload: data.dataPayload
    };
    state.viewMode = 'ai_html';

    closeExternalAiModal();
    navigateToStep(3);
    renderAiHtmlStage();
    renderCanvas();

    showToast(`🚀 HTML carregado no Studio! ${data.injectedData ? `(${data.rowCount.toLocaleString('pt-BR')} registros reais injetados)` : ''}`, 'success');
  } catch (err) {
    showToast(`Erro ao carregar HTML: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '⚡ Carregar HTML & Visualizar no Studio';
    }
  }
};

// =========================================================================
// AI MODEL & API KEY CONFIGURATION
// =========================================================================
window.updateAiBadgeUI = function() {
  const badge = document.getElementById('activeAiBadge');
  const banner = document.getElementById('sessionAiBanner');
  const qProv = document.getElementById('quickAiProvider');
  const qMod = document.getElementById('quickAiModel');
  const qKey = document.getElementById('quickAiKey');

  if (qProv && state.aiConfig?.provider) qProv.value = state.aiConfig.provider;
  if (qMod && state.aiConfig?.model) qMod.value = state.aiConfig.model;
  if (qKey && state.aiConfig?.apiKey) qKey.value = state.aiConfig.apiKey;

  if (state.aiConfig?.apiKey && state.aiConfig?.model) {
    if (badge) badge.textContent = `🔒 Sessão IA: ${state.aiConfig.model}`;
    if (banner) banner.style.display = 'none';
  } else {
    if (badge) badge.textContent = '🔑 Conectar IA (Sessão)';
    if (banner) banner.style.display = 'flex';
  }
};

window.syncQuickAiProvider = function(provider) {
  const defaults = {
    openai: 'gpt-4o-mini',
    gemini: 'gemini-3.8-flash',
    anthropic: 'claude-sonnet-4-20250514',
    openai_compatible: 'llama-3.3-70b-versatile'
  };
  const qMod = document.getElementById('quickAiModel');
  if (qMod) qMod.value = defaults[provider] || '';
};

window.applyQuickSessionAi = function() {
  const provider = document.getElementById('quickAiProvider')?.value || 'openai';
  const model = document.getElementById('quickAiModel')?.value.trim() || '';
  const apiKey = document.getElementById('quickAiKey')?.value.trim() || '';
  if (!model || !apiKey) {
    showToast('Preencha o Modelo e sua API Key para ativar a IA na sessão.', 'error');
    return;
  }
  state.aiConfig = { provider, model, apiKey, baseUrl: state.aiConfig?.baseUrl || '' };
  sessionStorage.setItem('dv_dash_ai_session', JSON.stringify(state.aiConfig));
  updateAiBadgeUI();
  showToast(`🔒 IA conectada apenas nesta sessão (${model})!`, 'success');
};

window.openAiConfigModal = function() {
  const modal = document.getElementById('aiConfigModal');
  if (!modal) return;
  document.getElementById('aiCfgProvider').value = state.aiConfig.provider || 'openai';
  document.getElementById('aiCfgModel').value = state.aiConfig.model || 'gpt-4o-mini';
  document.getElementById('aiCfgApiKey').value = state.aiConfig.apiKey || '';
  document.getElementById('aiCfgBaseUrl').value = state.aiConfig.baseUrl || '';
  document.getElementById('aiCfgStatusMsg').textContent = '';
  onAiProviderChanged(document.getElementById('aiCfgProvider').value);
  modal.classList.add('open');
};

window.closeAiConfigModal = function() {
  const modal = document.getElementById('aiConfigModal');
  if (modal) modal.classList.remove('open');
};

window.onAiProviderChanged = function(provider) {
  const baseWrap = document.getElementById('aiCfgBaseUrlWrap');
  if (baseWrap) baseWrap.style.display = provider === 'openai_compatible' ? 'flex' : 'none';

  const modelInput = document.getElementById('aiCfgModel');
  const defaults = {
    openai: 'gpt-4o-mini',
    gemini: 'gemini-3.8-flash',
    anthropic: 'claude-sonnet-4-20250514',
    openai_compatible: 'llama-3.3-70b-versatile'
  };
  if (modelInput && (!modelInput.value || Object.values(defaults).includes(modelInput.value) || modelInput.value === 'gemini-2.5-flash')) {
    modelInput.value = defaults[provider] || '';
  }
};

window.toggleAiKeyVisibility = function() {
  const inp = document.getElementById('aiCfgApiKey');
  if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
};

window.testAiConnection = async function() {
  const provider = document.getElementById('aiCfgProvider').value;
  const model = document.getElementById('aiCfgModel').value.trim();
  const apiKey = document.getElementById('aiCfgApiKey').value.trim();
  const baseUrl = document.getElementById('aiCfgBaseUrl').value.trim();
  const statusEl = document.getElementById('aiCfgStatusMsg');
  const btn = document.getElementById('btnTestAiConn');

  if (!apiKey || !model) {
    statusEl.innerHTML = '<span style="color:#f87171;">Informe o modelo e a API Key.</span>';
    return;
  }

  btn.disabled = true;
  statusEl.textContent = '⏳ Testando conexão...';
  try {
    const res = await fetch('/api/ai/test-connection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, model, apiKey, baseUrl })
    });
    const data = await res.json();
    if (data.success) {
      const usedNote = (data.modelUsed && data.modelUsed !== model) ? ` (usando fallback ${data.modelUsed})` : '';
      statusEl.innerHTML = `<span style="color:#34d399;font-weight:600;">✅ Conectado em ${data.latencyMs}ms${usedNote}!</span>`;
      if (data.modelUsed && data.modelUsed !== model) {
        document.getElementById('aiCfgModel').value = data.modelUsed;
      }
    } else {
      statusEl.innerHTML = `<span style="color:#f87171;">❌ ${data.error}</span>`;
    }
  } catch (e) {
    statusEl.innerHTML = `<span style="color:#f87171;">❌ ${e.message}</span>`;
  } finally {
    btn.disabled = false;
  }
};

window.listKeyModels = async function() {
  const provider = document.getElementById('aiCfgProvider').value;
  const apiKey = document.getElementById('aiCfgApiKey').value.trim();
  const baseUrl = document.getElementById('aiCfgBaseUrl').value.trim();
  const statusEl = document.getElementById('aiCfgStatusMsg');
  const box = document.getElementById('aiCfgModelsListBox');
  const btn = document.getElementById('btnListKeyModels');

  if (!apiKey) {
    statusEl.innerHTML = '<span style="color:#f87171;">Cole a API Key primeiro para listar os modelos.</span>';
    return;
  }

  btn.disabled = true;
  statusEl.textContent = '⏳ Buscando modelos disponíveis na sua chave...';
  try {
    const res = await fetch('/api/ai/list-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, apiKey, baseUrl })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao listar modelos');
    box.style.display = 'flex';
    box.innerHTML = '';
    (data.models || []).forEach(m => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'schema-chip';
      chip.style.cursor = 'pointer';
      chip.textContent = m;
      chip.onclick = () => {
        document.getElementById('aiCfgModel').value = m;
        statusEl.innerHTML = `<span style="color:#93c5fd;">Modelo selecionado: <strong>${m}</strong></span>`;
      };
      box.appendChild(chip);
    });
    statusEl.innerHTML = `<span style="color:#34d399;">✅ ${data.models.length} modelos disponíveis (clique para selecionar)</span>`;
  } catch (e) {
    statusEl.innerHTML = `<span style="color:#f87171;">❌ ${e.message}</span>`;
  } finally {
    btn.disabled = false;
  }
};

window.saveAiConfig = function() {
  state.aiConfig = {
    provider: document.getElementById('aiCfgProvider').value,
    model: document.getElementById('aiCfgModel').value.trim(),
    apiKey: document.getElementById('aiCfgApiKey').value.trim(),
    baseUrl: document.getElementById('aiCfgBaseUrl').value.trim()
  };
  sessionStorage.setItem('dv_dash_ai_session', JSON.stringify(state.aiConfig));
  updateAiBadgeUI();
  closeAiConfigModal();
  showToast(`🔒 IA ativa apenas nesta sessão: ${state.aiConfig.model || 'Local'}`, 'success');
};

window.clearAiConfig = function() {
  state.aiConfig = { provider: 'openai', model: 'gpt-4o-mini', apiKey: '', baseUrl: '' };
  sessionStorage.removeItem('dv_dash_ai_session');
  localStorage.removeItem('dv_dash_ai_config');
  document.getElementById('aiCfgApiKey').value = '';
  const qKey = document.getElementById('quickAiKey');
  if (qKey) qKey.value = '';
  updateAiBadgeUI();
  closeAiConfigModal();
  showToast('Chave removida da sessão.', 'info');
};

// =========================================================================
// LIVE AI-GENERATED HTML DASHBOARD STAGE (PREVIEW, COPY, S3 PACKAGE)
// =========================================================================
function renderAiHtmlStage() {
  const dash = state.generatedAiDash;
  if (!dash || !dash.html) return;

  const titleEl = document.getElementById('aiHtmlStageTitle');
  const metaEl = document.getElementById('aiHtmlStageMeta');
  const frame = document.getElementById('aiHtmlLiveFrame');
  const codeBox = document.getElementById('aiHtmlCodeBox');
  const s3Banner = document.getElementById('aiHtmlS3Banner');

  if (titleEl) titleEl.textContent = dash.title || 'Dashboard HTML Gerado pela IA';
  if (metaEl) metaEl.textContent = `Modelo: ${dash.model || 'IA'} • Fonte Oficial: ${state.activeSource}`;
  if (frame) frame.srcdoc = dash.html;
  if (codeBox) codeBox.value = dash.html;
  if (s3Banner) s3Banner.style.display = 'none';
}

window.copyGeneratedHtml = async function() {
  const html = state.generatedAiDash?.html;
  if (!html) return;
  try {
    await navigator.clipboard.writeText(html);
    showToast('📋 Código HTML copiado! Agora é só colar onde desejar.', 'success');
  } catch {
    const box = document.getElementById('aiHtmlCodeBox');
    document.getElementById('aiHtmlCodeWrap').style.display = 'block';
    if (box) { box.select(); document.execCommand('copy'); }
    showToast('📋 Código HTML selecionado e copiado!', 'success');
  }
};

window.downloadCurrentAiHtml = function() {
  const dash = state.generatedAiDash;
  if (!dash?.html) return;
  downloadExportFile(dash.filename || 'dashboard_ia.html', encodeURIComponent(dash.html));
};

window.toggleGeneratedHtmlCode = function() {
  const wrap = document.getElementById('aiHtmlCodeWrap');
  if (!wrap) return;
  wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
};

window.switchToBlocksView = function() {
  state.viewMode = 'blocks';
  renderCanvas();
};

window.openExportModal = async function(defaultTitle) {
  if (!requireActiveSource('exportar ou publicar no S3')) return;
  if (defaultTitle && dom.exportTitle) dom.exportTitle.value = defaultTitle;
  const folderInput = document.getElementById('exportFolderName');
  const existingSel = document.getElementById('exportExistingFolderSelect');
  if (dom.exportModal) dom.exportModal.classList.add('open');
  if (dom.exportFeedbackBox) dom.exportFeedbackBox.style.display = 'none';

  // Suggest folder slug from title if empty
  if (folderInput && !folderInput.value.trim()) {
    const raw = (dom.exportTitle?.value || 'dash_executivo')
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36);
    folderInput.value = raw ? `${raw}_v1` : `dash_${Date.now()}`;
  }

  try {
    const res = await fetch('/api/governance/state');
    const data = await res.json();
    if (data.success && Array.isArray(data.dashboards) && existingSel) {
      state.governance = {
        storageMode: data.storageMode,
        dynamoTable: data.dynamoTable,
        dashboards: data.dashboards,
        accesses: data.accesses || []
      };
      existingSel.innerHTML = '<option value="">✨ Nova pasta / versão...</option>' +
        data.dashboards.map(d => `<option value="${escapeHtmlAttr(d.pasta)}">${escapeHtmlAttr(d.pasta)} — ${escapeHtmlAttr(d.dash)}</option>`).join('');
    }
  } catch (_) {}
};

window.openExportModalForAiPublish = function() {
  const dash = state.generatedAiDash;
  openExportModal(dash?.title || 'Dashboard IA - DV Dash');
  setTimeout(() => document.getElementById('exportFolderName')?.focus(), 100);
};

window.selectExportAccessMode = function(requireAuth) {
  const chk = document.getElementById('exportRequireAuth');
  const btnProt = document.getElementById('btnExportModeProtected');
  const btnPub = document.getElementById('btnExportModePublic');
  const isProt = requireAuth !== false;
  if (chk) chk.checked = isProt;
  if (btnProt) {
    btnProt.style.background = isProt ? 'rgba(139,92,246,0.16)' : 'rgba(255,255,255,0.03)';
    btnProt.style.borderColor = isProt ? '#8b5cf6' : 'var(--border)';
  }
  if (btnPub) {
    btnPub.style.background = !isProt ? 'rgba(16,185,129,0.16)' : 'rgba(255,255,255,0.03)';
    btnPub.style.borderColor = !isProt ? '#10b981' : 'var(--border)';
  }
};

window.applyExistingFolderSelection = function() {
  const sel = document.getElementById('exportExistingFolderSelect');
  const folderInput = document.getElementById('exportFolderName');
  if (!sel || !folderInput || !sel.value) return;
  folderInput.value = sel.value;
  const match = (state.governance?.dashboards || []).find(d => d.pasta === sel.value);
  if (match && dom.exportTitle && match.dash) {
    dom.exportTitle.value = match.dash;
  }
  if (match && typeof match.requireAuth === 'boolean') {
    selectExportAccessMode(match.requireAuth);
  }
};

window.publishCurrentAiHtmlToS3 = async function() {
  openExportModalForAiPublish();
};

// =========================================================================
// VISIBLE FIELDS SIDEBAR (CLICK TO INSERT INTO AI PROMPT)
// =========================================================================
window.toggleFieldsPanel = function() {
  state.fieldsPanelOpen = !state.fieldsPanelOpen;
  const panel = document.getElementById('fieldsPanel');
  if (panel) panel.classList.toggle('open', state.fieldsPanelOpen);
};

window.togglePromptEditorSize = function() {
  const input = document.getElementById('canvasAiPromptInput');
  const btn = document.getElementById('btnExpandPrompt');
  if (!input) return;
  const isExpanded = input.classList.toggle('expanded');
  if (!isExpanded) input.style.height = '';
  if (btn) btn.textContent = isExpanded ? '🗗 Compactar' : '⛶ Expandir';
};

function insertFieldIntoPrompt(fieldName, targetId = 'canvasAiPromptInput') {
  const input = document.getElementById(targetId);
  if (!input) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  const val = input.value;
  const prefix = (start > 0 && val[start - 1] !== ' ' && val[start - 1] !== '\n') ? ' ' : '';
  const inserted = prefix + fieldName + ' ';
  input.value = val.substring(0, start) + inserted + val.substring(end);
  input.focus();
  const pos = start + inserted.length;
  input.setSelectionRange(pos, pos);
  showToast(`Campo "${fieldName}" inserido no prompt`, 'info');
}

function renderFieldsPanel() {
  const container = document.getElementById('fieldsPanelBody');
  if (!container) return;
  container.innerHTML = '';

  const cols = state.schema?.columns || [];
  if (cols.length === 0) {
    container.innerHTML = '<div style="color:var(--text-muted);font-size:0.8rem;padding:12px;">Nenhuma coluna carregada.</div>';
    return;
  }

  const measureNames = new Set((state.schema.measures || []).map(m => m.name));
  const dateNames = new Set((state.schema.dates || []).map(d => d.name));
  const calcNames = new Set((state.calculatedFields || []).map(c => c.name));

  const renderGroup = (title, icon, roleClass, items) => {
    if (!items.length) return;
    const hdr = document.createElement('div');
    hdr.className = 'fields-panel-group-label';
    hdr.textContent = `${icon} ${title} (${items.length})`;
    container.appendChild(hdr);
    items.forEach(col => {
      const el = document.createElement('div');
      el.className = `field-item ${roleClass}`;
      el.dataset.name = col.column_name;
      el.title = `Clique para inserir "${col.column_name}" (${col.column_type}) no prompt`;
      el.innerHTML = `
        <span class="field-item-name">${col.column_name}</span>
        <span class="field-item-type">${String(col.column_type || '').split('(')[0]}</span>
      `;
      el.onclick = () => insertFieldIntoPrompt(col.column_name);
      container.appendChild(el);
    });
  };

  renderGroup('Calculados', '✨', 'calc', cols.filter(c => calcNames.has(c.column_name)));
  renderGroup('Métricas', '🔢', 'measure', cols.filter(c => !calcNames.has(c.column_name) && measureNames.has(c.column_name)));
  renderGroup('Datas', '📅', 'date', cols.filter(c => dateNames.has(c.column_name)));
  renderGroup('Dimensões', '🔤', 'dimension', cols.filter(c => !calcNames.has(c.column_name) && !measureNames.has(c.column_name) && !dateNames.has(c.column_name)));
}

window.filterFieldsPanel = function(term) {
  const q = (term || '').toLowerCase();
  document.querySelectorAll('#fieldsPanelBody .field-item').forEach(el => {
    el.style.display = (el.dataset.name || '').toLowerCase().includes(q) ? 'flex' : 'none';
  });
};

// =========================================================================
// DASHBOARD INTERACTIVE FILTERS
// =========================================================================
async function hydrateAllFilterOptions() {
  const filters = state.widgets.filters || [];
  await Promise.all(filters.map(async flt => {
    try {
      const res = await fetch('/api/widget/filter-options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePath: state.activeSource,
          calculatedFields: state.calculatedFields || [],
          field: flt.field
        })
      });
      const data = await res.json();
      flt.options = Array.isArray(data.values) ? data.values : [];
    } catch {
      flt.options = [];
    }
  }));
}

window.addFilterToDashboard = async function(field, label) {
  if (!state.widgets.filters) state.widgets.filters = [];
  if (state.widgets.filters.some(f => f.field === field)) {
    showToast(`Filtro para "${field}" já está ativo.`, 'info');
    return;
  }
  const flt = { id: `flt_${Date.now()}`, field, label: label || field, options: [] };
  state.widgets.filters.push(flt);
  await hydrateAllFilterOptions();
  renderDashboardFiltersBar();
};

window.removeDashboardFilter = async function(id) {
  const flt = (state.widgets.filters || []).find(f => f.id === id);
  if (flt) delete state.activeFilters[flt.field];
  state.widgets.filters = (state.widgets.filters || []).filter(f => f.id !== id);
  renderDashboardFiltersBar();
  await refreshAllWidgets();
};

window.applyDashboardFilter = async function(field, val) {
  if (!val || val === 'ALL') delete state.activeFilters[field];
  else state.activeFilters[field] = val;
  await refreshAllWidgets();
};

window.clearAllDashboardFilters = async function() {
  state.activeFilters = {};
  renderDashboardFiltersBar();
  await refreshAllWidgets();
};

function renderDashboardFiltersBar() {
  const bar = document.getElementById('dashboardFiltersBar');
  if (!bar) return;
  const filters = state.widgets.filters || [];
  if (filters.length === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  bar.style.display = 'flex';
  bar.innerHTML = filters.map(f => {
    const curVal = state.activeFilters[f.field] || 'ALL';
    const opts = (f.options || []).map(v => `<option value="${String(v).replace(/"/g, '&quot;')}" ${String(curVal) === String(v) ? 'selected' : ''}>${v}</option>`).join('');
    return `
      <div class="dash-filter-chip">
        <div class="dash-filter-head">
          <span>🔍 ${f.label || f.field}</span>
          <button type="button" class="dash-filter-remove" title="Remover filtro" onclick="removeDashboardFilter('${f.id}')">&times;</button>
        </div>
        <select class="ctrl-select" style="padding: 6px 10px; font-size: 0.82rem;" onchange="applyDashboardFilter('${f.field}', this.value)">
          <option value="ALL">Todos (${f.field})</option>
          ${opts}
        </select>
      </div>
    `;
  }).join('') + `
    <button type="button" class="btn btn-secondary" style="font-size: 0.78rem; padding: 6px 12px;" onclick="clearAllDashboardFilters()">🧹 Limpar Filtros</button>
    <button type="button" class="btn btn-secondary" style="font-size: 0.78rem; padding: 6px 12px;" onclick="openAddFilterModal()">+ Filtro</button>
  `;
}

window.openAddFilterModal = function() {
  const modal = document.getElementById('addFilterModal');
  const sel = document.getElementById('newFilterField');
  const lbl = document.getElementById('newFilterLabel');
  if (!modal || !sel) return;
  const cols = state.schema?.columns || [];
  sel.innerHTML = cols.map(c => `<option value="${c.column_name}">${c.column_name} (${c.column_type})</option>`).join('');
  sel.onchange = () => { lbl.value = sel.value; };
  lbl.value = cols[0]?.column_name || '';
  modal.classList.add('open');
};

window.closeAddFilterModal = function() {
  const modal = document.getElementById('addFilterModal');
  if (modal) modal.classList.remove('open');
};

window.confirmAddFilter = async function() {
  const field = document.getElementById('newFilterField').value;
  const label = document.getElementById('newFilterLabel').value.trim() || field;
  closeAddFilterModal();
  await addFilterToDashboard(field, label);
  showToast(`🔍 Filtro "${label}" adicionado!`, 'success');
};

// =========================================================================
// CONVERT PASTED HTML MODAL
// =========================================================================
window.openConvertHtmlModal = function() {
  if (!requireActiveSource('converter um HTML')) return;
  const modal = document.getElementById('convertHtmlModal');
  if (!modal) return;
  document.getElementById('convertHtmlSourceLabel').textContent = state.activeSource;
  const chips = document.getElementById('convertHtmlFieldChips');
  if (chips) {
    chips.innerHTML = '';
    (state.schema?.columns || []).forEach(col => {
      const chip = document.createElement('span');
      chip.className = 'schema-chip';
      chip.style.cursor = 'pointer';
      chip.innerHTML = `<code>${col.column_name}</code>`;
      chip.onclick = () => insertFieldIntoPrompt(col.column_name, 'convertHtmlInstruction');
      chips.appendChild(chip);
    });
  }
  modal.classList.add('open');
};

window.closeConvertHtmlModal = function() {
  const modal = document.getElementById('convertHtmlModal');
  if (modal) modal.classList.remove('open');
};

window.runConvertHtml = async function() {
  const html = document.getElementById('convertHtmlInput').value.trim();
  const instruction = document.getElementById('convertHtmlInstruction').value.trim();
  const btn = document.getElementById('btnRunConvertHtml');
  if (!html) {
    alert('Cole o HTML pronto que deseja converter.');
    return;
  }

  btn.disabled = true;
  btn.textContent = '⏳ Convertendo com IA...';

  try {
    const res = await fetch('/api/ai/convert-html', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html,
        instruction,
        sourcePath: state.activeSource,
        calculatedFields: state.calculatedFields || [],
        aiConfig: state.aiConfig
      })
    });
    const data = await res.json();
    if (!data.success) {
      alert('Erro ao converter HTML: ' + data.error);
      return;
    }

    state.lastConvertedResult = data;
    document.getElementById('convertHtmlResultBox').style.display = 'block';
    document.getElementById('convertHtmlSummary').textContent = `✅ ${data.summary}`;
    document.getElementById('btnOpenConvertedTab').href = data.url;
    document.getElementById('convertHtmlPreviewFrame').srcdoc = data.html;
    document.getElementById('convertHtmlS3LinkBox').style.display = 'none';

    const pubBtn = document.getElementById('btnPublishConvertedS3');
    if (pubBtn) {
      pubBtn.onclick = async () => {
        pubBtn.disabled = true;
        pubBtn.textContent = '☁️ Publicando...';
        try {
          const pRes = await fetch('/api/export/publish-s3', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              filename: data.filename,
              html: data.html,
              targetBucket: state.htmlBucket
            })
          });
          const pData = await pRes.json();
          const linkBox = document.getElementById('convertHtmlS3LinkBox');
          linkBox.style.display = 'block';
          if (pData.success) {
            linkBox.innerHTML = `☁️ <strong>Publicado no S3!</strong> <a href="${pData.url}" target="_blank" style="color:#6ee7b7;text-decoration:underline;word-break:break-all;">${pData.url}</a>`;
          } else {
            linkBox.innerHTML = `<span style="color:#f87171;">Erro S3: ${pData.error}</span>`;
          }
        } finally {
          pubBtn.disabled = false;
          pubBtn.textContent = '☁️ Publicar no S3 (URL)';
        }
      };
    }

    showToast('✅ HTML convertido e conectado à fonte oficial!', 'success');
  } catch (e) {
    alert('Falha na conversão: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '⚡ Converter HTML com IA';
  }
};

window.importConvertedToCanvas = async function() {
  const dash = state.lastConvertedResult?.dashboard;
  if (!dash) return;
  state.chartInstances.forEach(c => c.destroy());
  state.chartInstances.clear();
  state.activeFilters = {};
  state.widgets.kpis = dash.kpis || [];
  state.widgets.charts = dash.charts || [];
  state.widgets.table = dash.table || null;
  state.widgets.filters = dash.filters || [];
  await hydrateAllFilterOptions();
  renderCanvas();
  closeConvertHtmlModal();
  showToast('🎨 Blocos do HTML importados para o Canvas visual!', 'success');
};

// =========================================================================
// AWS S3 HTML HOSTING BUCKET & PUBLISH URL
// =========================================================================
window.handleSetupHtmlBucket = async function() {
  const btn = document.getElementById('btnSetupHtmlBucket');
  const lbl = document.getElementById('exportHtmlBucketLabel');
  btn.disabled = true;
  btn.textContent = '⏳ Preparando Bucket...';
  try {
    const res = await fetch('/api/lake/setup-html-bucket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const data = await res.json();
    if (data.success) {
      state.htmlBucket = data.bucket;
      if (lbl) lbl.textContent = data.bucket + (data.publicConfigured ? ' (Website Público)' : ' (HTTPS Assinado)');
      showToast(data.note || `Bucket ${data.bucket} pronto!`, 'success');
    } else {
      alert('Erro ao preparar bucket HTML: ' + data.error);
    }
  } catch (e) {
    alert('Falha: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '🌐 Preparar Bucket HTML S3';
  }
};

window.handlePublishToS3 = async function() {
  const title = dom.exportTitle.value.trim() || 'Dashboard Executivo - DV Dash';
  const folderName = (document.getElementById('exportFolderName')?.value || '').trim();
  const requireAuth = document.getElementById('exportRequireAuth')?.checked !== false;
  const btn = document.getElementById('btnPublishS3');
  btn.disabled = true;
  btn.textContent = '☁️ Publicando no S3...';

  try {
    let htmlToPublish = state.viewMode === 'ai_html' && state.generatedAiDash?.html ? state.generatedAiDash.html : '';
    let filenameToPublish = state.generatedAiDash?.filename || `dashboard_${Date.now()}.html`;
    let dataPayload = state.generatedAiDash?.dataPayload || {
      filters: state.widgets.filters || [],
      kpis: state.widgets.kpis,
      charts: state.widgets.charts,
      table: state.widgets.table,
      sourcePath: state.activeSource
    };

    if (!htmlToPublish) {
      const expRes = await fetch('/api/export/standalone-html', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          theme: state.theme,
          sourcePath: state.activeSource,
          calculatedFields: state.calculatedFields || [],
          layout: state.layoutPreset,
          widgetsData: {
            filters: state.widgets.filters || [],
            kpis: state.widgets.kpis,
            charts: state.widgets.charts,
            chart1: state.widgets.charts[0] || null,
            chart2: state.widgets.charts[1] || null,
            table: state.widgets.table,
            sectionOrder: state.sectionOrder || ['kpis', 'charts', 'table']
          }
        })
      });
      const expData = await expRes.json();
      if (!expData.success) throw new Error(expData.error || 'Erro ao compilar HTML');
      htmlToPublish = expData.html;
      filenameToPublish = expData.filename;
    }

    // 2. Upload HTML + JS + data.json + access.json + fonte.parquet bundle to S3 HTML Bucket
    const pubRes = await fetch('/api/export/publish-s3', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folderName,
        title,
        requireAuth,
        filename: filenameToPublish,
        html: htmlToPublish,
        sourcePath: state.activeSource,
        dataPayload,
        targetBucket: state.htmlBucket
      })
    });
    const pubData = await pubRes.json();
    if (!pubData.success) throw new Error(pubData.error || 'Erro ao enviar HTML ao S3');
    state.htmlBucket = pubData.bucket;
    const lbl = document.getElementById('exportHtmlBucketLabel');
    if (lbl) lbl.textContent = pubData.bucket + (pubData.isPublicWebsite ? ' (HTTPS + Website Público)' : ' (HTTPS Assinado)');

    const liveUrl = pubData.httpsUrl || pubData.url;
    dom.exportFeedbackBox.style.display = 'block';
    dom.exportFeedbackBox.innerHTML = `
      ☁️ <strong>${pubData.updatedExisting ? 'Pasta Atualizada' : 'Publicado'} no AWS S3 (${pubData.bucket} / pasta <code>${escapeHtmlAttr(pubData.pasta)}</code>)!</strong><br>
      <span style="font-size:0.78rem;">Arquivos: <code>${(pubData.files || ['index.html']).join(', ')}</code> • ${requireAuth ? '🔒 Protegido por Token' : '🔓 Acesso Aberto'}</span>
      <div style="margin-top:6px; font-size:0.78rem; word-break:break-all; background:rgba(0,0,0,0.25); padding:8px; border-radius:6px;">
        <a href="${liveUrl}" target="_blank" style="color:#6ee7b7;">${liveUrl}</a>
      </div>
      <div style="margin-top: 8px; display: flex; gap: 8px; flex-wrap: wrap;">
        <a href="${liveUrl}" target="_blank" class="btn btn-primary" style="text-decoration: none;">↗️ Abrir Dashboard no S3</a>
        <button type="button" class="btn btn-secondary" onclick="navigator.clipboard?.writeText('${liveUrl}'); showToast('URL copiada!', 'success')">📋 Copiar URL</button>
        <button type="button" class="btn btn-ai" onclick="goToGovernanceForPasta('${escapeHtmlAttr(pubData.pasta)}')">🛡️ Gerenciar Acessos desta Pasta</button>
        <button type="button" class="btn btn-secondary" onclick="downloadExportFile('${filenameToPublish}', \`${encodeURIComponent(htmlToPublish)}\`)">📥 Baixar .html</button>
      </div>
    `;

    // Sync AI stage banner if visible
    const aiBanner = document.getElementById('aiHtmlS3Banner');
    if (aiBanner && state.viewMode === 'ai_html') {
      aiBanner.style.display = 'block';
      aiBanner.innerHTML = `☁️ <strong>Pasta <code>${escapeHtmlAttr(pubData.pasta)}</code> publicada no S3!</strong> <a href="${liveUrl}" target="_blank" style="color:#6ee7b7;">${liveUrl}</a>`;
    }

    loadGovernanceState().catch(() => {});
    showToast(`☁️ Dashboard publicado na pasta "${pubData.pasta}"!`, 'success');
  } catch (err) {
    alert('Falha ao publicar no S3: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '☁️ Publicar no S3 & Gerar URL';
  }
};

// =========================================================================
// GOVERNANCE SCREEN, DYNAMODB SCHEMA, TOKEN LIFECYCLE & EMAIL INVITES
// =========================================================================
function escapeHtmlAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateBr(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function getEmailSessionConfig() {
  try {
    const raw = sessionStorage.getItem('dv_dash_email_session');
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return { method: 'smtp', host: 'smtp.gmail.com', port: 587, user: '', pass: '' };
}

window.switchMainScreen = function(screen) {
  const mainStage = document.querySelector('main');
  const govScreen = document.getElementById('screenGovernance');
  const creatorGroup = document.getElementById('macCreatorGroup');
  const tabCreator = document.getElementById('tabScreenCreator');
  const tabGov = document.getElementById('tabScreenGovernance');
  const crumb = document.getElementById('workspaceBreadcrumb');

  if (screen === 'governance') {
    if (mainStage) mainStage.style.display = 'none';
    if (govScreen) govScreen.style.display = 'block';
    creatorGroup?.classList.remove('open');
    tabCreator?.classList.remove('active');
    tabGov?.classList.add('active');
    if (crumb) crumb.innerHTML = `<span class="crumb-pill">🛡️ Governança &amp; Acessos</span><span class="crumb-sep">›</span><span>Usuários, Tokens &amp; Regras RLS</span>`;
    loadGovernanceState();
  } else {
    if (govScreen) govScreen.style.display = 'none';
    if (mainStage) mainStage.style.display = '';
    creatorGroup?.classList.add('open');
    tabGov?.classList.remove('active');
    tabCreator?.classList.add('active');
    const stepLabels = { 1: '1. Fonte & Preview', 2: '2. Estilo & Layout', 3: '3. Studio Canvas' };
    if (crumb) crumb.innerHTML = `<span class="crumb-pill">🎨 Criação</span><span class="crumb-sep">›</span><span id="workspaceBreadcrumbSub">${stepLabels[state.currentStep] || '1. Fonte & Preview'}</span>`;
  }
};

window.loadGovernanceState = async function() {
  const badge = document.getElementById('govStorageBadge');
  try {
    const res = await fetch('/api/governance/state');
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erro ao carregar governança');
    state.governance = data;

    if (badge) {
      badge.textContent = data.storageMode === 'dynamodb'
        ? `🗄️ DynamoDB Ativo (${data.dynamoTable})`
        : `📦 Catálogo S3 + Local (Espelho ${data.dynamoTable})`;
    }
    renderGovernanceTables();
  } catch (e) {
    if (badge) badge.textContent = '❌ Erro: ' + e.message;
  }
};

window.checkDynamoDbGovernance = async function() {
  const btn = document.getElementById('btnCheckDynamo');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Testando AWS DynamoDB...'; }
  try {
    const res = await fetch('/api/governance/check-dynamodb', { method: 'POST' });
    const data = await res.json();
    showToast(data.message || (data.dynamoReady ? 'DynamoDB conectado!' : 'Sem permissão IAM DynamoDB'), data.dynamoReady ? 'success' : 'info');
    loadGovernanceState();
  } catch (e) {
    alert('Falha ao testar DynamoDB: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🗄️ Verificar DynamoDB'; }
  }
};

window.switchGovSubtab = function(tab) {
  ['catalog', 'users', 'rls', 'audit'].forEach(t => {
    document.getElementById('govSubtabBtn_' + t)?.classList.toggle('active', t === tab);
    const cap = t.charAt(0).toUpperCase() + t.slice(1);
    const panel = document.getElementById('govPanel' + cap);
    if (panel) panel.style.display = t === tab ? 'block' : 'none';
  });
};

let currentGovCatalogMode = 'grid';
window.setGovCatalogViewMode = function(mode) {
  currentGovCatalogMode = mode === 'list' ? 'list' : 'grid';
  document.getElementById('tbViewBtnGrid')?.classList.toggle('active', currentGovCatalogMode === 'grid');
  document.getElementById('tbViewBtnList')?.classList.toggle('active', currentGovCatalogMode === 'list');
  const gridEl = document.getElementById('govCatalogGrid');
  if (gridEl) gridEl.classList.toggle('list-mode', currentGovCatalogMode === 'list');
};

window.goToGovernanceForPasta = async function(pasta) {
  closeExportModal();
  switchMainScreen('governance');
  switchGovSubtab('catalog');
  await loadGovernanceState();
  if (pasta) openGovDashPermsModal(pasta);
};

let currentGovGrantMode = 'user';

window.setGovGrantMode = function(mode) {
  currentGovGrantMode = mode || 'user';
  document.querySelectorAll('.gov-mode-btn').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-mode') === currentGovGrantMode);
  });
  const uBox = document.getElementById('govGrantUserBox');
  const gBox = document.getElementById('govGrantGroupBox');
  const aBox = document.getElementById('govGrantAllBox');
  const overrideWrap = document.getElementById('govGrantOverrideGroupWrap');
  if (uBox) uBox.style.display = currentGovGrantMode === 'user' ? 'flex' : 'none';
  if (gBox) gBox.style.display = currentGovGrantMode === 'group' ? 'block' : 'none';
  if (aBox) aBox.style.display = currentGovGrantMode === 'all' ? 'block' : 'none';
  if (overrideWrap) overrideWrap.style.display = currentGovGrantMode === 'group' ? 'none' : 'flex';
  refreshGovGrantFormTypeUI();
};

function refreshGovGrantFormTypeUI() {
  const selVal = document.getElementById('govGrantExistingUserSelect')?.value;
  const users = state.governance?.users || [];
  const usr = (currentGovGrantMode === 'user' && selVal && selVal !== '__manual__')
    ? users.find(u => u.email_usuario === selVal)
    : null;
  const isInterno = usr?.tipo_usuario === 'INTERNO';
  const noteEl = document.getElementById('govGrantInternalNote');
  const expRow = document.getElementById('govGrantExpiryRow');
  const btn = document.getElementById('btnCreateGovAccess');

  if (noteEl) noteEl.style.display = isInterno ? 'block' : 'none';
  if (expRow) expRow.style.display = isInterno ? 'none' : 'grid';
  if (btn && !btn.disabled) {
    btn.textContent = isInterno
      ? '🏢 Liberar Acesso no Workspace (Sem Token)'
      : '🔑 Conceder Acesso & Gerar Token';
  }
}

window.onSelectGovGrantUser = function(val) {
  const wrap = document.getElementById('govGrantInlineEmailWrap');
  if (wrap) wrap.style.display = val === '__manual__' ? 'flex' : 'none';
  refreshGovGrantFormTypeUI();
};

window.toggleGovUserPassField = function() {
  const tipo = document.getElementById('govUserTypeSelect')?.value;
  const wrap = document.getElementById('govUserPassWrap');
  if (wrap) wrap.style.display = tipo === 'INTERNO' ? 'flex' : 'none';
};

window.renderGovernanceTables = function() {
  const gov = state.governance || { dashboards: [], groups: [], users: [], accesses: [], auditLogs: [] };
  const dashboards = gov.dashboards || [];
  const groups = gov.groups || [];
  const users = gov.users || [];
  const accesses = gov.accesses || [];
  const auditLogs = gov.auditLogs || [];
  const usersByEmail = new Map(users.map(u => [String(u.email_usuario || '').toLowerCase(), u]));

  // Summary stats & tab counters
  const activeCount = accesses.filter(a => a.token_status === 'ATIVO').length;
  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };
  setTxt('govStatDashboards', dashboards.length);
  setTxt('govStatActive', activeCount);
  setTxt('govStatUsers', users.length);
  setTxt('govStatGroups', groups.length);
  setTxt('govStatAudit', auditLogs.length);
  setTxt('sidebarGovCount', activeCount);
  setTxt('govTabCountCatalog', dashboards.length);
  setTxt('govTabCountUsers', `${users.length} / ${groups.length}`);
  setTxt('govTabCountRls', groups.filter(g => g.rlsRegra).length);
  setTxt('govTabCountAudit', auditLogs.length);

  // Portal links
  const s3PortalAnchor = document.getElementById('govPortalS3Anchor');
  const portalTxt = document.getElementById('govPortalLinksText');
  if (s3PortalAnchor) {
    if (gov.portalS3Url) {
      s3PortalAnchor.style.display = 'inline-block';
      s3PortalAnchor.href = gov.portalS3Url;
    } else {
      s3PortalAnchor.style.display = 'none';
    }
  }
  if (portalTxt) {
    portalTxt.innerHTML = `Local: <a href="/portal.html" target="_blank" style="color:#6ee7b7;">${location.origin}/portal.html</a>` +
      (gov.portalS3Url ? ` • S3: <a href="${escapeHtmlAttr(gov.portalS3Url)}" target="_blank" style="color:#93c5fd;">${escapeHtmlAttr(gov.portalS3Url)}</a>` : '');
  }

  // Populate Catalog Filter dropdowns
  const catSrcSel = document.getElementById('govCatalogSourceFilter');
  if (catSrcSel) {
    const prevS = catSrcSel.value;
    const distinctSrcs = Array.from(new Set(dashboards.map(d => d.sourcePath).filter(Boolean)));
    catSrcSel.innerHTML = `<option value="">Todas as fontes</option>` +
      distinctSrcs.map(s => `<option value="${escapeHtmlAttr(s)}">${escapeHtmlAttr(s.split('/').pop() || s)}</option>`).join('');
    if (prevS && distinctSrcs.includes(prevS)) catSrcSel.value = prevS;
  }
  const catGrpSel = document.getElementById('govCatalogGroupFilter');
  if (catGrpSel) {
    const prevG = catGrpSel.value;
    catGrpSel.innerHTML = `<option value="">Todos os grupos</option>` +
      groups.map(g => `<option value="${escapeHtmlAttr(g.nome)}">${escapeHtmlAttr(g.nome)}</option>`).join('');
    if (prevG && groups.some(g => g.nome === prevG)) catGrpSel.value = prevG;
  }

  renderGovernanceCatalog();

  // Dropdown in Grant Access Form
  const pastaSelect = document.getElementById('govAccessPastaSelect');
  if (pastaSelect) {
    const prev = pastaSelect.value;
    if (!dashboards.length) {
      pastaSelect.innerHTML = '<option value="">Publique um dashboard no S3 primeiro...</option>';
    } else {
      pastaSelect.innerHTML = dashboards.map(d =>
        `<option value="${escapeHtmlAttr(d.pasta)}">${escapeHtmlAttr(d.pasta)} — ${escapeHtmlAttr(d.dash)}</option>`
      ).join('');
      if (prev && dashboards.some(d => d.pasta === prev)) pastaSelect.value = prev;
    }
  }

  // Existing users dropdown (so admin does NOT need to retype email!)
  const userSel = document.getElementById('govGrantExistingUserSelect');
  if (userSel) {
    const prevU = userSel.value;
    const activeUsers = users.filter(u => u.status !== 'BLOQUEADO');
    userSel.innerHTML =
      activeUsers.map(u => `<option value="${escapeHtmlAttr(u.email_usuario)}">${u.tipo_usuario === 'INTERNO' ? '🏢' : '🌐'} ${escapeHtmlAttr(u.nome || u.email_usuario)} (${escapeHtmlAttr(u.email_usuario)})${u.grupo ? ` • ${escapeHtmlAttr(u.grupo)}` : ''}</option>`).join('') +
      `<option value="__manual__">✍️ Digitar outro e-mail avulso...</option>`;
    if (prevU && (prevU === '__manual__' || activeUsers.some(u => u.email_usuario === prevU))) {
      userSel.value = prevU;
    }
    onSelectGovGrantUser(userSel.value);
  }

  // Group selectors across Grant, Users, Filter
  const grpOptsHtml = `<option value="">-- Usar grupo padrão do usuário / Sem grupo --</option>` +
    groups.map(g => `<option value="${escapeHtmlAttr(g.nome)}">🏷️ ${escapeHtmlAttr(g.nome)}${g.rlsRegra ? ` (${escapeHtmlAttr(g.rlsRegra)})` : ''}</option>`).join('');

  const groupSelect = document.getElementById('govAccessGroupSelect');
  if (groupSelect) {
    const prevGrp = groupSelect.value;
    groupSelect.innerHTML = grpOptsHtml;
    if (prevGrp && groups.some(g => g.nome === prevGrp)) groupSelect.value = prevGrp;
  }

  const bulkGroupSel = document.getElementById('govGrantGroupBulkSelect');
  if (bulkGroupSel) {
    const prevBG = bulkGroupSel.value;
    bulkGroupSel.innerHTML = groups.length
      ? groups.map(g => {
          const cnt = users.filter(u => (u.grupo || '').toLowerCase() === (g.nome || '').toLowerCase()).length;
          return `<option value="${escapeHtmlAttr(g.nome)}">🏷️ ${escapeHtmlAttr(g.nome)} (${cnt} usuário(s))${g.rlsRegra ? ` — ${escapeHtmlAttr(g.rlsRegra)}` : ''}</option>`;
        }).join('')
      : '<option value="">Crie um grupo na aba Grupos & RLS primeiro...</option>';
    if (prevBG && groups.some(g => g.nome === prevBG)) bulkGroupSel.value = prevBG;
  }

  const userGroupSel = document.getElementById('govUserGroupSelect');
  if (userGroupSel) {
    const prevUG = userGroupSel.value;
    userGroupSel.innerHTML = `<option value="">-- Sem grupo RLS --</option>` +
      groups.map(g => `<option value="${escapeHtmlAttr(g.nome)}">🏷️ ${escapeHtmlAttr(g.nome)}${g.rlsRegra ? ` (${escapeHtmlAttr(g.rlsRegra)})` : ''}</option>`).join('');
    if (prevUG && groups.some(g => g.nome === prevUG)) userGroupSel.value = prevUG;
  }

  const groupFilter = document.getElementById('govGroupFilter');
  if (groupFilter) {
    const prevF = groupFilter.value;
    groupFilter.innerHTML =
      `<option value="">Todos os Grupos</option>` +
      `<option value="__none__">Sem grupo</option>` +
      groups.map(g => `<option value="${escapeHtmlAttr(g.nome)}">${escapeHtmlAttr(g.nome)}</option>`).join('');
    if (prevF) groupFilter.value = prevF;
  }

  // Populate RLS source dropdowns
  populateGovRlsSourcesDropdowns(dashboards);

  // Render Groups management chips
  const groupsListEl = document.getElementById('govGroupsList');
  if (groupsListEl) {
    if (!groups.length) {
      groupsListEl.innerHTML = `<span style="color:var(--text-muted); font-size:0.82rem;">Nenhuma regra/grupo RLS criado ainda. Selecione a fonte, o campo e o valor acima para criar.</span>`;
    } else {
      groupsListEl.innerHTML = groups.map(g => {
        const count = users.filter(u => (u.grupo || '').toLowerCase() === (g.nome || '').toLowerCase()).length;
        const fonteShort = g.fonte ? g.fonte.split('/').pop() : '';
        return `
          <div class="gov-group-chip">
            <div>
              <strong>🏷️ ${escapeHtmlAttr(g.nome)}</strong>
              <span style="color:var(--text-muted); font-size:0.74rem; margin-left:6px;">(${count} usuário(s))</span>
              ${fonteShort ? `<div style="font-size:0.71rem; color:var(--text-muted); margin-top:2px;">📄 Fonte: <code>${escapeHtmlAttr(fonteShort)}</code></div>` : ''}
              ${g.rlsRegra ? `<div style="font-size:0.73rem; color:#93c5fd; margin-top:2px;">🔒 Regra: <code>${escapeHtmlAttr(g.rlsRegra)}</code></div>` : ''}
            </div>
            <button type="button" class="btn btn-secondary" style="padding:2px 7px; font-size:0.7rem; color:#f87171;" title="Excluir Grupo" onclick="deleteGovernanceGroup('${escapeHtmlAttr(g.nome)}')">✕</button>
          </div>
        `;
      }).join('');
    }
  }

  // Accesses table
  const tbody = document.getElementById('govAccessTableBody');
  if (tbody) {
    const textFilter = (document.getElementById('govFilterInput')?.value || '').trim().toLowerCase();
    const statusFilter = document.getElementById('govStatusFilter')?.value || '';
    const grpFilterVal = document.getElementById('govGroupFilter')?.value || '';

    const filtered = accesses.filter(rec => {
      if (statusFilter && rec.token_status !== statusFilter) return false;
      if (grpFilterVal === '__none__' && rec.grupo) return false;
      if (grpFilterVal && grpFilterVal !== '__none__' && (rec.grupo || '').toLowerCase() !== grpFilterVal.toLowerCase()) return false;
      if (!textFilter) return true;
      const hay = `${rec.bucket} ${rec.pasta} ${rec.dash} ${rec.email_usuario} ${rec.grupo || ''} ${rec.token} ${rec.token_status}`.toLowerCase();
      return hay.includes(textFilter);
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; color:var(--text-muted); padding:20px;">Nenhum registro de acesso encontrado.</td></tr>`;
    } else {
      tbody.innerHTML = filtered.map(rec => {
        const statusClass = (rec.token_status || 'ATIVO').toLowerCase();
        const shortUrl = (rec.url || '').length > 32 ? rec.url.slice(0, 32) + '...' : rec.url;
        const curGrp = rec.grupo || '';
        const usrObj = usersByEmail.get(String(rec.email_usuario || '').toLowerCase());
        const tipo = usrObj?.tipo_usuario || 'EXTERNO';
        const grpOptions = `<option value="">-- Sem grupo --</option>` +
          groups.map(g => `<option value="${escapeHtmlAttr(g.nome)}" ${curGrp.toLowerCase() === g.nome.toLowerCase() ? 'selected' : ''}>${escapeHtmlAttr(g.nome)}</option>`).join('');

        const isInternalGrant = rec.acesso_interno || (tipo === 'INTERNO' && String(rec.token || '').startsWith('dv_int_'));
        const tokenCellHtml = isInternalGrant
          ? `<span class="user-type-pill interno">🏢 Acesso Portal (Sem Token)</span>`
          : `<div style="display:flex; align-items:center; gap:4px;"><code style="font-size:0.72rem;">${escapeHtmlAttr(rec.token)}</code><button type="button" class="btn btn-secondary" style="padding:2px 6px; font-size:0.7rem;" onclick="navigator.clipboard?.writeText('${escapeHtmlAttr(rec.token)}'); showToast('Token copiado!', 'info')">📋</button></div>`;
        const expCellHtml = isInternalGrant || !rec.expiracao_token
          ? `<span style="color:#6ee7b7; font-size:0.76rem;">Permanente (Portal)</span>`
          : formatDateBr(rec.expiracao_token);

        return `
          <tr>
            <td><code>${escapeHtmlAttr(rec.pasta)}</code></td>
            <td>${escapeHtmlAttr(rec.dash)}</td>
            <td><strong>${escapeHtmlAttr(rec.email_usuario)}</strong></td>
            <td><span class="user-type-pill ${tipo.toLowerCase()}">${tipo === 'INTERNO' ? '🏢 INTERNO' : '🌐 EXTERNO'}</span></td>
            <td>
              <select class="gov-inline-group-select" title="Alterar grupo RLS do usuário" onchange="updateGovAccessGroup('${escapeHtmlAttr(rec.id)}', this.value)">
                ${grpOptions}
              </select>
            </td>
            <td>${tokenCellHtml}</td>
            <td style="white-space:nowrap;">${expCellHtml}</td>
        <td><span class="token-badge ${statusClass}">${escapeHtmlAttr(rec.token_status)}</span></td>
        <td style="white-space:nowrap;">
          <div style="display:flex; gap:4px;">
            <button type="button" class="btn btn-primary" style="padding:3px 7px; font-size:0.72rem;" title="Enviar E-mail com Token" onclick="sendGovInviteEmail('${escapeHtmlAttr(rec.id)}')">✉️</button>
            <button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem;" title="Copiar Convite" onclick="copyGovInvite('${escapeHtmlAttr(rec.id)}')">📨</button>
            <button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem;" title="Renovar +7 dias" onclick="updateGovAccessStatus('${escapeHtmlAttr(rec.id)}', 'renew', 168)">🔄</button>
            ${rec.token_status === 'REVOGADO'
              ? `<button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem;" title="Reativar" onclick="updateGovAccessStatus('${escapeHtmlAttr(rec.id)}', 'activate')">✅</button>`
              : `<button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem;" title="Revogar Token" onclick="updateGovAccessStatus('${escapeHtmlAttr(rec.id)}', 'revoke')">🚫</button>`
            }
            <button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem; color:#f87171;" title="Excluir" onclick="updateGovAccessStatus('${escapeHtmlAttr(rec.id)}', 'delete')">🗑️</button>
          </div>
        </td>
      </tr>
    `;
      }).join('');
    }
  }

  renderGovernanceUsersTable();
  renderGovUsersGroupsPanel();
  renderGovernanceAuditTable();
  if (document.getElementById('govDashPermsModal')?.classList.contains('open')) {
    renderGovPermsModalTable();
  }
};

window.renderGovernanceCatalog = function() {
  const gridEl = document.getElementById('govCatalogGrid');
  const lblEl = document.getElementById('govCatalogCountLbl');
  if (!gridEl) return;

  const gov = state.governance || { dashboards: [], accesses: [], auditLogs: [] };
  const dashboards = gov.dashboards || [];
  const accesses = gov.accesses || [];
  const logs = gov.auditLogs || [];

  const q = (document.getElementById('govCatalogSearch')?.value || '').trim().toLowerCase();
  const srcFilter = document.getElementById('govCatalogSourceFilter')?.value || '';
  const grpFilter = document.getElementById('govCatalogGroupFilter')?.value || '';
  const authFilter = document.getElementById('govCatalogAuthFilter')?.value || '';
  const sortMode = document.getElementById('govCatalogSort')?.value || 'recent';

  let list = dashboards.map(d => {
    const dashAccesses = accesses.filter(a => a.pasta === d.pasta && a.token_status === 'ATIVO');
    const viewCount = logs.filter(l => l.pasta === d.pasta).length;
    return { ...d, activeUsers: dashAccesses.length, viewCount, groups: dashAccesses.map(a => a.grupo).filter(Boolean) };
  }).filter(d => {
    if (srcFilter && d.sourcePath !== srcFilter) return false;
    if (grpFilter && !d.groups.some(g => g.toLowerCase() === grpFilter.toLowerCase())) return false;
    if (authFilter === 'protected' && !d.requireAuth) return false;
    if (authFilter === 'open' && d.requireAuth) return false;
    if (q) {
      const hay = `${d.dash} ${d.pasta} ${d.sourcePath || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (sortMode === 'views') list.sort((a, b) => b.viewCount - a.viewCount);
  else if (sortMode === 'name') list.sort((a, b) => String(a.dash || '').localeCompare(String(b.dash || '')));
  else list.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));

  if (lblEl) lblEl.textContent = `${list.length} dashboard(s) encontrado(s)`;
  gridEl.classList.toggle('list-mode', currentGovCatalogMode === 'list');

  if (!list.length) {
    gridEl.innerHTML = `<div style="grid-column:1/-1; padding:36px; text-align:center; color:var(--text-muted); border:1px dashed var(--border); border-radius:16px;">Nenhum dashboard encontrado com estes filtros. Publique um dashboard no S3 pela tela Criação.</div>`;
    return;
  }

  gridEl.innerHTML = list.map(d => `
    <article class="tb-card">
      <div class="tb-thumb-wrap" onclick="openGovDashPreviewModal('${escapeHtmlAttr(d.pasta)}')" title="Clique para visualizar o dashboard">
        <iframe class="tb-thumb-frame" src="/api/governance/preview?pasta=${encodeURIComponent(d.pasta)}&thumb=1" loading="lazy" tabindex="-1"></iframe>
        <div class="tb-thumb-overlay">
          <span class="tb-lock-badge">${d.requireAuth ? '🔒 Protegido' : '🌐 Link Público'}</span>
          <span class="tb-preview-cta">👁️ Preview</span>
        </div>
      </div>
      <div class="tb-card-body">
        <div class="tb-card-title" title="${escapeHtmlAttr(d.dash)}">${escapeHtmlAttr(d.dash)}</div>
        <div class="tb-card-meta">
          <span>📁 <code>${escapeHtmlAttr(d.pasta)}</code></span>
          <span>👁️ ${d.viewCount} • 👥 ${d.activeUsers}</span>
        </div>
      </div>
      <div class="tb-card-actions">
        <button type="button" class="btn btn-secondary" onclick="openGovDashPreviewModal('${escapeHtmlAttr(d.pasta)}')">👁️ Preview</button>
        <button type="button" class="btn btn-ai" onclick="openGovDashPermsModal('${escapeHtmlAttr(d.pasta)}')">🔑 Permissões</button>
        <a href="${escapeHtmlAttr(d.url)}" target="_blank" class="btn btn-primary" style="text-decoration:none;">↗️ S3</a>
      </div>
    </article>
  `).join('');
};

window.openGovDashPreviewModal = function(pasta) {
  const dash = (state.governance?.dashboards || []).find(d => d.pasta === pasta);
  if (!dash) return;
  document.getElementById('govPreviewModalTitle').textContent = `👁️ ${dash.dash}`;
  document.getElementById('govPreviewModalMeta').textContent = `Pasta: ${dash.pasta} • Fonte: ${(dash.sourcePath || '').split('/').pop() || 'Lakehouse'}`;
  document.getElementById('govPreviewModalS3Btn').href = dash.url;
  document.getElementById('govPreviewModalPermsBtn').onclick = () => {
    closeGovDashPreviewModal();
    openGovDashPermsModal(pasta);
  };
  document.getElementById('govPreviewModalFrame').src = `/api/governance/preview?pasta=${encodeURIComponent(pasta)}&t=${Date.now()}`;
  document.getElementById('govDashPreviewModal')?.classList.add('open');
};

window.closeGovDashPreviewModal = function() {
  document.getElementById('govDashPreviewModal')?.classList.remove('open');
  const fr = document.getElementById('govPreviewModalFrame');
  if (fr) fr.src = 'about:blank';
};

window.renderGovPermsPublicBanner = function(dash) {
  const banner = document.getElementById('govPermsPublicBanner');
  const titleEl = document.getElementById('govPermsAccessModeTitle');
  const descEl = document.getElementById('govPermsAccessModeDesc');
  const urlRow = document.getElementById('govPermsPublicUrlRow');
  const urlCode = document.getElementById('govPermsPublicUrlCode');
  const openLink = document.getElementById('govPermsPublicOpenLink');
  const toggleBtn = document.getElementById('btnToggleGovPublicAccess');
  if (!banner || !dash) return;

  const isPublic = !dash.requireAuth;
  if (isPublic) {
    banner.style.background = 'rgba(16,185,129,0.12)';
    banner.style.borderColor = 'rgba(16,185,129,0.38)';
    if (titleEl) titleEl.textContent = '🌐 Link Público Ativo (Acesso Aberto sem Token)';
    if (descEl) descEl.textContent = 'Qualquer pessoa com a URL abaixo pode visualizar este dashboard diretamente, sem precisar de usuário ou token.';
    if (urlRow) urlRow.style.display = 'flex';
    if (urlCode) urlCode.textContent = dash.url || '';
    if (openLink) openLink.href = dash.url || '#';
    if (toggleBtn) {
      toggleBtn.textContent = '🔒 Ativar Proteção (Token/Login)';
      toggleBtn.className = 'btn btn-secondary';
    }
  } else {
    banner.style.background = 'rgba(139,92,246,0.09)';
    banner.style.borderColor = 'rgba(139,92,246,0.28)';
    if (titleEl) titleEl.textContent = '🔒 Modo Protegido (Exige Token ou Login no Portal)';
    if (descEl) descEl.textContent = 'Somente usuários autorizados abaixo (ou internos no Portal BI) conseguem abrir a URL no S3.';
    if (urlRow) urlRow.style.display = 'none';
    if (toggleBtn) {
      toggleBtn.textContent = '🌐 Tornar Link Público (Sem Token)';
      toggleBtn.className = 'btn btn-primary';
    }
  }
};

window.copyGovDashPublicUrl = async function() {
  const url = document.getElementById('govPermsPublicUrlCode')?.textContent || '';
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    showToast('📋 Link público copiado! Qualquer pessoa com esta URL pode acessar o dashboard.', 'success');
  } catch {
    showToast('URL: ' + url, 'info');
  }
};

window.toggleGovDashPublicAccess = async function() {
  const pasta = document.getElementById('govAccessPastaSelect')?.value;
  if (!pasta) return;
  const dash = (state.governance?.dashboards || []).find(d => d.pasta === pasta);
  if (!dash) return;

  const targetRequireAuth = !dash.requireAuth;
  const btn = document.getElementById('btnToggleGovPublicAccess');
  if (btn) {
    btn.disabled = true;
    btn.textContent = targetRequireAuth ? '⏳ Ativando proteção no S3...' : '⏳ Liberando link público no S3...';
  }

  try {
    const res = await fetch('/api/governance/dashboard-auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pasta, requireAuth: targetRequireAuth })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao atualizar modo de acesso');

    dash.requireAuth = data.requireAuth;
    if (data.url) dash.url = data.url;
    renderGovPermsPublicBanner(dash);
    if (typeof loadGovernanceState === 'function') await loadGovernanceState();

    showToast(
      data.requireAuth
        ? '🔒 Dashboard agora está PROTEGIDO no S3 (exige Token ou Login no Portal).'
        : '🌐 Link Público ativado no S3! Qualquer pessoa com a URL abre direto sem token.',
      'success'
    );
  } catch (err) {
    showToast(`Erro ao alterar modo de acesso: ${err.message}`, 'error');
    renderGovPermsPublicBanner(dash);
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.openGovDashPermsModal = function(pasta) {
  const dash = (state.governance?.dashboards || []).find(d => d.pasta === pasta);
  const pastaInput = document.getElementById('govAccessPastaSelect');
  if (pastaInput) pastaInput.value = pasta;
  document.getElementById('govPermsModalTitle').textContent = `🔑 Permissões — ${dash?.dash || pasta}`;
  document.getElementById('govPermsModalSub').textContent = `Pasta S3: ${pasta} • Bucket: ${dash?.bucket || state.htmlBucket || ''}`;
  const banner = document.getElementById('govCreatedTokenBanner');
  if (banner) banner.style.display = 'none';
  if (dash) renderGovPermsPublicBanner(dash);
  setGovGrantMode('user');
  renderGovPermsModalTable();
  document.getElementById('govDashPermsModal')?.classList.add('open');
};

window.closeGovDashPermsModal = function() {
  document.getElementById('govDashPermsModal')?.classList.remove('open');
};

window.renderGovPermsModalTable = function() {
  const tbody = document.getElementById('govPermsModalTableBody');
  const pasta = document.getElementById('govAccessPastaSelect')?.value;
  if (!tbody || !pasta) return;

  const gov = state.governance || { users: [], groups: [], accesses: [] };
  const usersByEmail = new Map((gov.users || []).map(u => [String(u.email_usuario || '').toLowerCase(), u]));
  const groups = gov.groups || [];
  const list = (gov.accesses || []).filter(a => a.pasta === pasta);

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:18px;">Nenhum usuário com acesso a este dashboard ainda.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(rec => {
    const usrObj = usersByEmail.get(String(rec.email_usuario || '').toLowerCase());
    const tipo = usrObj?.tipo_usuario || 'EXTERNO';
    const isInternalGrant = rec.acesso_interno || (tipo === 'INTERNO' && String(rec.token || '').startsWith('dv_int_'));
    const statusClass = (rec.token_status || 'ATIVO').toLowerCase();
    const grpOptions = `<option value="">-- Sem grupo --</option>` +
      groups.map(g => `<option value="${escapeHtmlAttr(g.nome)}" ${(rec.grupo || '').toLowerCase() === g.nome.toLowerCase() ? 'selected' : ''}>${escapeHtmlAttr(g.nome)}</option>`).join('');
    const accessCell = isInternalGrant
      ? `<span class="user-type-pill interno">🏢 Portal (Sem Token)</span>`
      : `<div style="display:flex;align-items:center;gap:4px;"><code style="font-size:0.7rem;">${escapeHtmlAttr(rec.token)}</code><button type="button" class="btn btn-secondary" style="padding:2px 5px;font-size:0.68rem;" onclick="navigator.clipboard?.writeText('${escapeHtmlAttr(rec.token)}');showToast('Token copiado!','info')">📋</button></div>`;

    return `
      <tr>
        <td><strong>${escapeHtmlAttr(rec.email_usuario)}</strong><br><span class="user-type-pill ${tipo.toLowerCase()}">${tipo}</span></td>
        <td><select class="gov-inline-group-select" style="max-width:125px;" onchange="updateGovAccessGroup('${escapeHtmlAttr(rec.id)}', this.value)">${grpOptions}</select></td>
        <td>${accessCell}</td>
        <td><span class="token-badge ${statusClass}">${escapeHtmlAttr(rec.token_status)}</span></td>
        <td style="white-space:nowrap;">
          <div style="display:flex;gap:3px;">
            <button type="button" class="btn btn-primary" style="padding:3px 6px;font-size:0.7rem;" title="Enviar E-mail" onclick="sendGovInviteEmail('${escapeHtmlAttr(rec.id)}')">✉️</button>
            ${rec.token_status === 'REVOGADO'
              ? `<button type="button" class="btn btn-secondary" style="padding:3px 6px;font-size:0.7rem;" title="Reativar" onclick="updateGovAccessStatus('${escapeHtmlAttr(rec.id)}','activate')">✅</button>`
              : `<button type="button" class="btn btn-secondary" style="padding:3px 6px;font-size:0.7rem;" title="Revogar" onclick="updateGovAccessStatus('${escapeHtmlAttr(rec.id)}','revoke')">🚫</button>`
            }
            <button type="button" class="btn btn-secondary" style="padding:3px 6px;font-size:0.7rem;color:#f87171;" title="Remover" onclick="updateGovAccessStatus('${escapeHtmlAttr(rec.id)}','delete')">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
};

window.renderGovUsersGroupsPanel = function() {
  const host = document.getElementById('govUsersGroupsList');
  if (!host) return;
  const gov = state.governance || { groups: [], users: [] };
  const groups = gov.groups || [];
  const users = gov.users || [];

  if (!groups.length) {
    host.innerHTML = `<div style="color:var(--text-muted); font-size:0.82rem; padding:10px;">Nenhum grupo criado ainda. Crie ao lado para agrupar seus usuários!</div>`;
    return;
  }

  host.innerHTML = groups.map(g => {
    const members = users.filter(u => (u.grupo || '').toLowerCase() === (g.nome || '').toLowerCase());
    const nonMembers = users.filter(u => (u.grupo || '').toLowerCase() !== (g.nome || '').toLowerCase());
    const membersHtml = members.length
      ? members.map(m => `
          <span class="gov-member-chip">
            ${m.tipo_usuario === 'INTERNO' ? '🏢' : '🌐'} ${escapeHtmlAttr(m.nome || m.email_usuario)}
            <button type="button" style="background:none;border:none;color:#f87171;cursor:pointer;font-size:0.74rem;" title="Remover do grupo" onclick="updateGovUserAction('${escapeHtmlAttr(m.email_usuario)}', 'set_group', '')">×</button>
          </span>
        `).join('')
      : `<span style="font-size:0.75rem; color:var(--text-muted);">Nenhum usuário neste grupo ainda.</span>`;

    const addSelectHtml = nonMembers.length
      ? `<select class="ctrl-input" style="padding:4px 8px; font-size:0.75rem; flex:1;" onchange="if(this.value){ updateGovUserAction(this.value, 'set_group', '${escapeHtmlAttr(g.nome)}'); this.value=''; }">
           <option value="">+ Adicionar usuário ao grupo...</option>
           ${nonMembers.map(u => `<option value="${escapeHtmlAttr(u.email_usuario)}">${escapeHtmlAttr(u.nome || u.email_usuario)} (${escapeHtmlAttr(u.email_usuario)})</option>`).join('')}
         </select>`
      : '';

    return `
      <div class="gov-group-member-card">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <strong>🏷️ ${escapeHtmlAttr(g.nome)}</strong>
            ${g.rlsRegra ? `<span class="user-type-pill interno" style="margin-left:6px;">RLS: ${escapeHtmlAttr(g.rlsRegra)}</span>` : ''}
            ${g.descricao ? `<div style="font-size:0.74rem; color:var(--text-muted); margin-top:2px;">${escapeHtmlAttr(g.descricao)}</div>` : ''}
          </div>
          <button type="button" class="btn btn-secondary" style="padding:3px 8px; font-size:0.72rem; color:#f87171;" onclick="deleteGovernanceGroup('${escapeHtmlAttr(g.nome)}')">🗑️</button>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:6px;">${membersHtml}</div>
        ${addSelectHtml ? `<div style="display:flex; gap:6px;">${addSelectHtml}</div>` : ''}
      </div>
    `;
  }).join('');
};

window.createSimpleGovernanceGroup = async function() {
  const nomeEl = document.getElementById('govSimpleGroupName');
  const descEl = document.getElementById('govSimpleGroupDesc');
  const nome = nomeEl?.value.trim();
  const descricao = descEl?.value.trim() || '';
  if (!nome) return alert('Informe o nome do grupo.');
  try {
    const res = await fetch('/api/governance/groups/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome, descricao })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erro ao criar grupo');
    if (nomeEl) nomeEl.value = '';
    if (descEl) descEl.value = '';
    await loadGovernanceState();
    showToast(`🏷️ Grupo "${data.group.nome}" criado!`, 'success');
  } catch (e) {
    alert('Erro: ' + e.message);
  }
};

window.renderGovernanceUsersTable = function() {
  const tbody = document.getElementById('govUsersTableBody');
  if (!tbody) return;
  const users = state.governance?.users || [];
  const groups = state.governance?.groups || [];
  if (!users.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:20px;">Nenhum usuário cadastrado ainda.</td></tr>`;
    return;
  }

  tbody.innerHTML = users.map(u => {
    const tipo = u.tipo_usuario || 'EXTERNO';
    const isBloq = u.status === 'BLOQUEADO';
    const grpOpts = `<option value="">-- Sem grupo --</option>` +
      groups.map(g => `<option value="${escapeHtmlAttr(g.nome)}" ${(u.grupo || '').toLowerCase() === g.nome.toLowerCase() ? 'selected' : ''}>${escapeHtmlAttr(g.nome)}</option>`).join('');
    return `
      <tr>
        <td><strong>${escapeHtmlAttr(u.nome || u.email_usuario)}</strong><br><span style="font-size:0.74rem; color:var(--text-muted);">${escapeHtmlAttr(u.email_usuario)}</span></td>
        <td><span class="user-type-pill ${tipo.toLowerCase()}">${tipo === 'INTERNO' ? '🏢 INTERNO' : '🌐 EXTERNO'}</span></td>
        <td>
          <select class="gov-inline-group-select" onchange="updateGovUserAction('${escapeHtmlAttr(u.email_usuario)}', 'set_group', this.value)">
            ${grpOpts}
          </select>
        </td>
        <td style="font-size:0.75rem;">
          ${u.hasPassword ? '<span style="color:#6ee7b7;">🔒 Criptografada</span>' : '<span style="color:var(--text-muted);">— (Token)</span>'}
        </td>
        <td><span class="token-badge ${isBloq ? 'revogado' : 'ativo'}">${escapeHtmlAttr(u.status || 'ATIVO')}</span></td>
        <td style="white-space:nowrap;">
          <div style="display:flex; gap:4px;">
            <button type="button" class="btn btn-primary" style="padding:3px 7px; font-size:0.72rem;" title="Definir / Resetar Senha (torna INTERNO)" onclick="resetGovUserPassword('${escapeHtmlAttr(u.email_usuario)}')">🔑</button>
            <button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem;" title="Alternar INTERNO / EXTERNO" onclick="updateGovUserAction('${escapeHtmlAttr(u.email_usuario)}', 'toggle_type')">🔄</button>
            <button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem;" title="${isBloq ? 'Ativar' : 'Bloquear'}" onclick="updateGovUserAction('${escapeHtmlAttr(u.email_usuario)}', 'toggle_status')">${isBloq ? '✅' : '🚫'}</button>
            <button type="button" class="btn btn-secondary" style="padding:3px 7px; font-size:0.72rem; color:#f87171;" title="Excluir Usuário" onclick="updateGovUserAction('${escapeHtmlAttr(u.email_usuario)}', 'delete')">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
};

window.renderGovernanceAuditTable = function() {
  const tbody = document.getElementById('govAuditTableBody');
  if (!tbody) return;
  const logs = state.governance?.auditLogs || [];
  const q = (document.getElementById('govAuditFilterInput')?.value || '').trim().toLowerCase();
  const filtered = logs.filter(l => {
    if (!q) return true;
    return `${l.email_usuario} ${l.tipo_usuario} ${l.dash} ${l.pasta} ${l.grupo} ${l.metodo_acesso}`.toLowerCase().includes(q);
  });

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:20px;">Nenhuma visualização registrada ainda. Assim que um usuário validar e abrir um dashboard, aparecerá aqui.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(l => `
    <tr>
      <td style="white-space:nowrap;">${formatDateBr(l.viewed_at)}</td>
      <td><strong>${escapeHtmlAttr(l.email_usuario)}</strong></td>
      <td><span class="user-type-pill ${(l.tipo_usuario || 'EXTERNO').toLowerCase()}">${escapeHtmlAttr(l.tipo_usuario || 'EXTERNO')}</span></td>
      <td>${escapeHtmlAttr(l.dash)}</td>
      <td><code>${escapeHtmlAttr(l.pasta)}</code></td>
      <td>${l.grupo ? `<code>${escapeHtmlAttr(l.grupo)}</code>` : '<span style="color:var(--text-muted);">—</span>'}</td>
      <td><span class="token-badge ativo">${escapeHtmlAttr(l.metodo_acesso || 'TOKEN_GATE')}</span></td>
    </tr>
  `).join('');
};

window.createGovernanceUser = async function() {
  const nome = document.getElementById('govUserNameInput')?.value.trim();
  const email = document.getElementById('govUserEmailInput')?.value.trim();
  const tipo = document.getElementById('govUserTypeSelect')?.value || 'EXTERNO';
  const grupo = document.getElementById('govUserGroupSelect')?.value || '';
  const senha = document.getElementById('govUserPassInput')?.value || '';
  if (!email) return alert('Informe o e-mail do usuário.');

  const btn = document.getElementById('btnSaveGovUser');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Salvando...'; }
  try {
    const res = await fetch('/api/governance/users/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome, email_usuario: email, tipo_usuario: tipo, grupo, senha })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao salvar usuário');
    document.getElementById('govUserNameInput').value = '';
    document.getElementById('govUserEmailInput').value = '';
    document.getElementById('govUserPassInput').value = '';
    await loadGovernanceState();
    showToast(`👤 Usuário ${email} (${tipo}) salvo e sincronizado!`, 'success');
  } catch (e) {
    alert('Erro: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '💾 Salvar Usuário'; }
  }
};

window.resetGovUserPassword = async function(email) {
  const customPass = prompt(`Definir nova senha para ${email} (Portal Interno).\nDeixe em branco e clique OK para gerar uma senha forte automática:`);
  if (customPass === null) return;
  const sendEmail = confirm('Deseja também tentar enviar a nova senha por e-mail via AWS SES para esse usuário?');

  try {
    const res = await fetch('/api/governance/users/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email_usuario: email, nova_senha: customPass.trim(), sendEmail })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erro ao resetar senha');
    await loadGovernanceState();
    const extra = sendEmail
      ? (data.emailSent ? '\n✉️ E-mail enviado com sucesso via SES!' : `\n⚠️ E-mail não enviado: ${data.emailError}`)
      : '';
    alert(`🔑 Senha definida/criptografada no DynamoDB para ${email}:\n\nSenha: ${data.temporaryPassword}${extra}`);
  } catch (e) {
    alert('Erro: ' + e.message);
  }
};

window.updateGovUserAction = async function(email, action, grupo) {
  if (action === 'delete' && !confirm(`Remover o usuário ${email} e todos os acessos vinculados a ele?`)) return;
  try {
    const res = await fetch('/api/governance/users/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email_usuario: email, action, grupo })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erro ao atualizar usuário');
    await loadGovernanceState();
    showToast('Usuário atualizado com sucesso!', 'success');
  } catch (e) {
    alert('Erro: ' + e.message);
  }
};

window.syncPortalS3Manual = async function() {
  try {
    showToast('🔄 Sincronizando Portal Workspace no S3...', 'info');
    const res = await fetch('/api/portal/sync', { method: 'POST' });
    const d = await res.json();
    if (!d.success) throw new Error(d.error || 'Falha ao sincronizar');
    showToast(`✅ Portal sincronizado no S3 (${d.internalUsers} usuário(s) internos)!`, 'success');
  } catch (e) {
    alert('Erro: ' + e.message);
  }
};

window.grantGovernanceAccessUnified = async function() {
  const pasta = document.getElementById('govAccessPastaSelect')?.value;
  if (!pasta) return alert('Selecione a pasta do dashboard.');
  const dashObj = (state.governance?.dashboards || []).find(d => d.pasta === pasta);
  const bucket = dashObj?.bucket || state.htmlBucket;
  const preset = document.getElementById('govAccessExpiryPreset')?.value;
  const customDt = document.getElementById('govAccessCustomExpiry')?.value;
  const overrideGroup = document.getElementById('govAccessGroupSelect')?.value || '';

  let payload = {
    bucket,
    pasta,
    mode: currentGovGrantMode,
    expiresInHours: preset !== 'custom' ? Number(preset || 168) : undefined,
    customExpiration: preset === 'custom' && customDt ? new Date(customDt).toISOString() : undefined
  };

  if (currentGovGrantMode === 'user') {
    const selVal = document.getElementById('govGrantExistingUserSelect')?.value;
    const email = selVal === '__manual__'
      ? (document.getElementById('govAccessEmailInput')?.value.trim() || '')
      : (selVal || '');
    if (!email) return alert('Selecione um usuário da lista ou digite um e-mail.');
    payload.email_usuario = email;
    payload.grupo = overrideGroup;
  } else if (currentGovGrantMode === 'group') {
    const grp = document.getElementById('govGrantGroupBulkSelect')?.value;
    if (!grp) return alert('Selecione o grupo RLS para conceder em lote.');
    payload.grupo = grp;
  } else {
    payload.grupo = overrideGroup;
  }

  const btn = document.getElementById('btnCreateGovAccess');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Gerando Token(s)...'; }

  try {
    const res = await fetch('/api/governance/access/grant-bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao conceder acesso');

    const first = (data.records || [])[0];
    const banner = document.getElementById('govCreatedTokenBanner');
    if (banner && first) {
      banner.style.display = 'block';
      if (data.count === 1 && first.acesso_interno) {
        banner.innerHTML = `
          ✅ <strong>Acesso liberado no Workspace para ${escapeHtmlAttr(first.email_usuario)} (INTERNO)</strong> na pasta <code>${escapeHtmlAttr(first.pasta)}</code>${first.grupo ? ` • Grupo RLS: <code>${escapeHtmlAttr(first.grupo)}</code>` : ''}!<br>
          🏢 <em>Não precisa de token nem prazo de expiração</em> — o usuário já enxerga este painel direto no Portal com login e senha.
        `;
      } else if (data.count === 1) {
        banner.innerHTML = `
          ✅ <strong>Acesso concedido para ${escapeHtmlAttr(first.email_usuario)}</strong> na pasta <code>${escapeHtmlAttr(first.pasta)}</code>${first.grupo ? ` • Grupo RLS: <code>${escapeHtmlAttr(first.grupo)}</code>` : ''}!<br>
          🔑 Token: <code style="font-size:0.86rem; font-weight:700;">${escapeHtmlAttr(first.token)}</code> (expira em ${formatDateBr(first.expiracao_token)})<br>
          <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:0.76rem;" onclick="sendGovInviteEmail('${escapeHtmlAttr(first.id)}')">✉️ Enviar Token por E-mail</button>
            <button type="button" class="btn btn-secondary" style="padding:4px 10px; font-size:0.76rem;" onclick="copyGovInvite('${escapeHtmlAttr(first.id)}')">📋 Copiar Convite Completo</button>
          </div>
        `;
      } else {
        banner.innerHTML = `✅ <strong>${data.count} acessos liberados em lote</strong> para a pasta <code>${escapeHtmlAttr(pasta)}</code> e sincronizados com DynamoDB, Portal S3 e <code>access.json</code>!`;
      }
    }

    await loadGovernanceState();

    const autoSend = document.getElementById('govAutoSendEmailCheck')?.checked;
    if (autoSend && data.records?.length) {
      for (const r of data.records) {
        await sendGovInviteEmail(r.id);
      }
    } else {
      showToast(`🔑 ${data.count} acesso(s) liberado(s) e sincronizado(s)!`, 'success');
    }
  } catch (e) {
    alert('Erro ao conceder acesso: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; refreshGovGrantFormTypeUI(); }
  }
};

window.selectGovPasta = function(pasta) {
  switchGovSubtab('catalog');
  openGovDashPermsModal(pasta);
};

window.toggleCustomGovExpiry = function() {
  const preset = document.getElementById('govAccessExpiryPreset')?.value;
  const wrap = document.getElementById('govCustomExpiryWrap');
  if (wrap) wrap.style.display = preset === 'custom' ? 'flex' : 'none';
};

const govSchemaCache = new Map();

function populateGovRlsSourcesDropdowns(dashboards) {
  const sourceMap = new Map();
  (dashboards || []).forEach(d => {
    if (d.sourcePath && !sourceMap.has(d.sourcePath)) {
      const short = d.sourcePath.split('/').pop() || d.sourcePath;
      sourceMap.set(d.sourcePath, `${short} (${d.pasta})`);
    }
  });
  if (state.activeSource && !sourceMap.has(state.activeSource)) {
    const short = state.activeSource.split('/').pop() || state.activeSource;
    sourceMap.set(state.activeSource, `${short} (Fonte Atual)`);
  }

  const optionsHtml = sourceMap.size
    ? Array.from(sourceMap.entries()).map(([src, lbl]) => `<option value="${escapeHtmlAttr(src)}">${escapeHtmlAttr(lbl)}</option>`).join('')
    : `<option value="">Publique um dashboard ou selecione uma fonte...</option>`;

  [
    ['govStandaloneGroupFonte', 'govStandaloneGroupCampo'],
    ['govNewGroupFonte', 'govNewGroupCampo']
  ].forEach(([srcId, fieldId]) => {
    const sel = document.getElementById(srcId);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = optionsHtml;
    if (prev && sourceMap.has(prev)) sel.value = prev;
    if (sel.value) loadGovSourceFields(srcId, fieldId);
  });
}

window.loadGovSourceFields = async function(sourceSelectId, fieldSelectId) {
  const srcEl = document.getElementById(sourceSelectId);
  const fldEl = document.getElementById(fieldSelectId);
  if (!srcEl || !fldEl) return;
  const sourcePath = srcEl.value;
  if (!sourcePath) {
    fldEl.innerHTML = '<option value="">Selecione a fonte...</option>';
    return;
  }

  let cols = govSchemaCache.get(sourcePath);
  if (!cols) {
    fldEl.innerHTML = '<option value="">⏳ Lendo colunas...</option>';
    try {
      const res = await fetch('/api/lake/schema', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourcePath, calculatedFields: state.calculatedFields || [] })
      });
      const data = await res.json();
      cols = Array.isArray(data.columns) ? data.columns : (Array.isArray(data.schema) ? data.schema : []);
      if (cols.length) govSchemaCache.set(sourcePath, cols);
    } catch {
      cols = [];
    }
  }

  const prevFld = fldEl.value;
  if (!cols.length) {
    fldEl.innerHTML = '<option value="">Nenhuma coluna encontrada</option>';
    return;
  }
  fldEl.innerHTML = '<option value="">-- Escolha o campo --</option>' +
    cols.map(c => `<option value="${escapeHtmlAttr(c.column_name)}">${escapeHtmlAttr(c.column_name)} (${escapeHtmlAttr(c.column_type || '')})</option>`).join('');
  if (prevFld && cols.some(c => c.column_name === prevFld)) fldEl.value = prevFld;
};

window.toggleNewGovGroupFields = function() {
  const val = document.getElementById('govAccessGroupSelect')?.value;
  const wrap = document.getElementById('govNewGroupFields');
  if (wrap) wrap.style.display = val === '__new__' ? 'flex' : 'none';
};

window.createGovernanceGroupStandalone = async function() {
  const nomeEl = document.getElementById('govStandaloneGroupName');
  const fonteEl = document.getElementById('govStandaloneGroupFonte');
  const campoEl = document.getElementById('govStandaloneGroupCampo');
  const opEl = document.getElementById('govStandaloneGroupOp');
  const regraEl = document.getElementById('govStandaloneGroupRegra');

  const nome = nomeEl?.value.trim();
  const fonte = fonteEl?.value.trim() || '';
  const campo = campoEl?.value.trim() || '';
  const operador = opEl?.value || '=';
  const regra = regraEl?.value.trim() || '';

  if (!nome) return alert('Informe o nome da regra / grupo.');
  if (campo && !regra) return alert(`Informe o valor da regra para o campo "${campo}".`);

  try {
    const res = await fetch('/api/governance/groups/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome, fonte, campo, operador, regra })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erro ao criar grupo');
    if (nomeEl) nomeEl.value = '';
    if (regraEl) regraEl.value = '';
    await loadGovernanceState();
    showToast(`🏷️ Regra RLS "${data.group.nome}" (${data.group.rlsRegra || 'Sem filtro'}) criada!`, 'success');
  } catch (e) {
    alert('Erro ao criar grupo: ' + e.message);
  }
};

window.deleteGovernanceGroup = async function(nome) {
  if (!confirm(`Excluir o grupo "${nome}"? Os usuários desse grupo ficarão sem vínculo RLS.`)) return;
  try {
    const res = await fetch('/api/governance/groups/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erro ao excluir grupo');
    await loadGovernanceState();
    showToast(`Grupo "${nome}" removido.`, 'info');
  } catch (e) {
    alert('Erro: ' + e.message);
  }
};

window.updateGovAccessGroup = async function(id, grupo) {
  try {
    const res = await fetch('/api/governance/access/update-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action: 'set_group', grupo })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erro ao atualizar grupo');
    await loadGovernanceState();
    showToast(grupo ? `🏷️ Usuário associado ao grupo "${grupo}"!` : 'Vínculo de grupo removido.', 'success');
  } catch (e) {
    alert('Erro: ' + e.message);
  }
};

window.createGovernanceAccess = async function() {
  const pasta = document.getElementById('govAccessPastaSelect')?.value;
  const email = document.getElementById('govAccessEmailInput')?.value.trim();
  const groupSelVal = document.getElementById('govAccessGroupSelect')?.value || '';
  const newGroupName = groupSelVal === '__new__' ? (document.getElementById('govNewGroupName')?.value.trim() || '') : '';
  const newGroupFonte = groupSelVal === '__new__' ? (document.getElementById('govNewGroupFonte')?.value.trim() || '') : '';
  const newGroupCampo = groupSelVal === '__new__' ? (document.getElementById('govNewGroupCampo')?.value.trim() || '') : '';
  const newGroupOperador = groupSelVal === '__new__' ? (document.getElementById('govNewGroupOp')?.value || '=') : '=';
  const newGroupRegra = groupSelVal === '__new__' ? (document.getElementById('govNewGroupRegra')?.value.trim() || '') : '';
  const preset = document.getElementById('govAccessExpiryPreset')?.value;
  const customDt = document.getElementById('govAccessCustomExpiry')?.value;
  if (!pasta || !email) return alert('Selecione a pasta e informe o e-mail do usuário.');
  if (groupSelVal === '__new__' && !newGroupName) return alert('Informe o nome da nova regra / grupo.');
  if (groupSelVal === '__new__' && newGroupCampo && !newGroupRegra) return alert(`Informe o valor da regra para o campo "${newGroupCampo}".`);

  const dashObj = (state.governance?.dashboards || []).find(d => d.pasta === pasta);
  const btn = document.getElementById('btnCreateGovAccess');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Gerando Token...'; }

  try {
    const body = {
      bucket: dashObj?.bucket || state.htmlBucket,
      pasta,
      email_usuario: email,
      grupo: groupSelVal === '__new__' ? '' : groupSelVal,
      newGroupName,
      newGroupFonte,
      newGroupCampo,
      newGroupOperador,
      newGroupRegra,
      expiresInHours: preset !== 'custom' ? Number(preset || 168) : undefined,
      customExpiration: preset === 'custom' && customDt ? new Date(customDt).toISOString() : undefined
    };
    const res = await fetch('/api/governance/access/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao gerar token');

    const rec = data.record;
    const banner = document.getElementById('govCreatedTokenBanner');
    if (banner) {
      banner.style.display = 'block';
      banner.innerHTML = `
        ✅ <strong>Acesso criado para ${escapeHtmlAttr(rec.email_usuario)}</strong> na pasta <code>${escapeHtmlAttr(rec.pasta)}</code>${rec.grupo ? ` • Grupo RLS: <code>${escapeHtmlAttr(rec.grupo)}</code>` : ''}!<br>
        🔑 Token: <code style="font-size:0.86rem; font-weight:700;">${escapeHtmlAttr(rec.token)}</code> (expira em ${formatDateBr(rec.expiracao_token)})<br>
        <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:0.76rem;" onclick="sendGovInviteEmail('${escapeHtmlAttr(rec.id)}')">✉️ Enviar Token por E-mail</button>
          <button type="button" class="btn btn-secondary" style="padding:4px 10px; font-size:0.76rem;" onclick="copyGovInvite('${escapeHtmlAttr(rec.id)}')">📋 Copiar Convite Completo</button>
          <a href="${openGovMailtoHref(rec)}" class="btn btn-secondary" style="padding:4px 10px; font-size:0.76rem; text-decoration:none;">📬 Abrir no Cliente de E-mail</a>
        </div>
      `;
    }
    document.getElementById('govAccessEmailInput').value = '';
    if (document.getElementById('govNewGroupName')) document.getElementById('govNewGroupName').value = '';
    if (document.getElementById('govNewGroupRegra')) document.getElementById('govNewGroupRegra').value = '';
    if (newGroupName && document.getElementById('govAccessGroupSelect')) {
      document.getElementById('govAccessGroupSelect').value = '';
    }
    await loadGovernanceState();

    const autoSend = document.getElementById('govAutoSendEmailCheck')?.checked;
    if (autoSend) {
      await sendGovInviteEmail(rec.id);
    } else {
      showToast(`🔑 Token criado e sincronizado com o S3 & DynamoDB!`, 'success');
    }
  } catch (e) {
    alert('Erro ao criar acesso: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🔑 Gerar Token & Vincular Acesso'; }
  }
};

window.updateGovAccessStatus = async function(id, action, renewHours) {
  if (action === 'delete' && !confirm('Remover este acesso da tabela e do manifesto no S3?')) return;
  try {
    const res = await fetch('/api/governance/access/update-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action, renewHours })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao atualizar status');
    await loadGovernanceState();
    showToast(`Status atualizado (${action.toUpperCase()}) e sincronizado com o S3!`, 'success');
  } catch (e) {
    alert('Erro: ' + e.message);
  }
};

function findGovAccess(id) {
  return (state.governance?.accesses || []).find(a => a.id === id);
}

function buildGovInviteText(rec) {
  return `Olá!\n\nVocê recebeu acesso ao dashboard "${rec.dash}" (pasta ${rec.pasta}).\n\n🔗 URL do Dashboard: ${rec.url}\n👤 E-mail autorizado: ${rec.email_usuario}\n🔑 Token de Acesso: ${rec.token}\n⏳ Validade: ${formatDateBr(rec.expiracao_token)}\n\nAo abrir o link, informe seu e-mail e cole o token acima para liberar a visualização.`;
}

function openGovMailtoHref(rec) {
  const subj = encodeURIComponent(`[DV Dash] Acesso ao Dashboard: ${rec.dash}`);
  const body = encodeURIComponent(buildGovInviteText(rec));
  return `mailto:${encodeURIComponent(rec.email_usuario)}?subject=${subj}&body=${body}`;
}

window.copyGovInvite = async function(id) {
  const rec = findGovAccess(id);
  if (!rec) return;
  await navigator.clipboard?.writeText(buildGovInviteText(rec));
  showToast(`📨 Convite completo de ${rec.email_usuario} copiado!`, 'success');
};

function getSesSenderAddress() {
  return (sessionStorage.getItem('dv_dash_ses_from') || 'tokens@dsrflowlake.cloud').trim();
}

window.openEmailConfigModal = async function() {
  const fromEl = document.getElementById('emailCfgFrom');
  if (fromEl) fromEl.value = getSesSenderAddress();
  document.getElementById('emailConfigModal')?.classList.add('open');

  const box = document.getElementById('sesIdentitiesStatusBox');
  if (box) {
    box.innerHTML = '⏳ Consultando identidades verificadas no Amazon SES...';
    try {
      const r = await fetch('/api/governance/check-ses');
      const d = await r.json();
      if (d.success) {
        const ver = (d.verifiedIdentities || []).map(x => `<code>${escapeHtmlAttr(x)}</code>`).join(', ') || 'nenhuma';
        const pend = (d.pendingIdentities || []).map(x => `<code>${escapeHtmlAttr(x)}</code>`).join(', ');
        box.innerHTML = `✅ <strong>SES Conectado:</strong> Verificados: ${ver}${pend ? ` • Pendentes: ${pend}` : ''}`;
      } else {
        box.innerHTML = `⚠️ ${escapeHtmlAttr(d.error || 'Erro ao consultar SES')}`;
      }
    } catch (e) {
      box.innerHTML = `⚠️ ${escapeHtmlAttr(e.message)}`;
    }
  }
};

window.closeEmailConfigModal = function() {
  document.getElementById('emailConfigModal')?.classList.remove('open');
};

window.saveEmailConfig = function() {
  const fromAddr = (document.getElementById('emailCfgFrom')?.value || 'tokens@dsrflowlake.cloud').trim();
  sessionStorage.setItem('dv_dash_ses_from', fromAddr);
  const pill = document.getElementById('btnSesStatusPill');
  if (pill) pill.textContent = `✉️ AWS SES: ${fromAddr}`;
  closeEmailConfigModal();
  showToast(`✉️ Remetente padrão SES definido: ${fromAddr}`, 'success');
};

window.sendGovInviteEmail = async function(id) {
  const rec = findGovAccess(id);
  if (!rec) return;
  const fromEmail = getSesSenderAddress();

  try {
    showToast(`✉️ Enviando via AWS SES (${fromEmail}) para ${rec.email_usuario}...`, 'info');
    const res = await fetch('/api/governance/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        method: 'ses',
        smtpConfig: { fromEmail }
      })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Falha ao enviar via AWS SES');
    showToast(`✅ E-mail enviado via AWS SES (${data.from || fromEmail}) para ${rec.email_usuario}!`, 'success');
  } catch (e) {
    alert(`Falha ao enviar via AWS SES para ${rec.email_usuario}:\n\n${e.message}\n\nVocê pode clicar em 📨 Copiar Convite enquanto aguarda a saída do Sandbox SES.`);
  }
};
