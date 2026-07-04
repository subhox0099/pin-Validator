document.addEventListener('DOMContentLoaded', () => {
  // DOM Elements
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const selectedFileContainer = document.getElementById('selectedFileContainer');
  const uploadBtn = document.getElementById('uploadBtn');
  const uploadForm = document.getElementById('uploadForm');
  
  const adminConsoleBody = document.getElementById('adminConsoleBody');
  const clearAdminLogsBtn = document.getElementById('clearAdminLogsBtn');
  
  // Stat Badges
  const statPincodes = document.getElementById('statPincodes');
  const statAreas = document.getElementById('statAreas');
  const statExcelImports = document.getElementById('statExcelImports');

  // Import Steps
  const stages = {
    upload: document.getElementById('step-upload'),
    parse: document.getElementById('step-parse'),
    map: document.getElementById('step-map'),
    db: document.getElementById('step-db')
  };

  let selectedFile = null;
  let isUploading = false;

  // Helper: Get Current Timestamp String
  function getTimestamp() {
    const now = new Date();
    return now.toTimeString().split(' ')[0];
  }

  // Helper: Append a Log to the Admin Console Terminal
  function addAdminLog(msg, type = 'info') {
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    
    let icon = '<i class="fa-solid fa-chevron-right text-muted"></i>';
    if (type === 'success') icon = '<i class="fa-solid fa-circle-check text-green"></i>';
    if (type === 'error') icon = '<i class="fa-solid fa-circle-exclamation text-red"></i>';
    if (type === 'warning') icon = '<i class="fa-solid fa-triangle-exclamation text-orange"></i>';
    if (type === 'system') icon = '<i class="fa-solid fa-info-circle text-blue"></i>';
    
    entry.innerHTML = `
      <span class="log-time">[${getTimestamp()}]</span>
      <span class="log-msg">${icon} ${msg}</span>
    `;
    
    adminConsoleBody.appendChild(entry);
    adminConsoleBody.scrollTop = adminConsoleBody.scrollHeight;
  }

  // Fetch and Load Database Stats
  async function loadStats() {
    try {
      const response = await fetch('/api/admin/stats');
      const data = await response.json();
      
      if (data.success) {
        statPincodes.textContent = data.stats.totalPincodes.toLocaleString();
        statAreas.textContent = data.stats.totalPostOffices.toLocaleString();
        
        // Excel import count
        const excelImportsCount = data.stats.sources.excel_import || data.stats.sources.excel_upload || 0;
        statExcelImports.textContent = excelImportsCount.toLocaleString();
      }
    } catch (err) {
      console.error('Failed to load database stats:', err);
      addAdminLog('Error loading database statistics.', 'error');
    }
  }

  // Initial Load
  loadStats();

  // Clear Logs Button
  clearAdminLogsBtn.addEventListener('click', () => {
    adminConsoleBody.innerHTML = `
      <div class="log-entry system">
        <span class="log-time">[${getTimestamp()}]</span>
        <span class="log-msg"><i class="fa-solid fa-circle-info text-blue"></i> Console logs cleared. Dashboard ready.</span>
      </div>
    `;
  });

  // Reset Timeline Stages
  function resetTimeline() {
    Object.keys(stages).forEach(key => {
      const stage = stages[key];
      stage.className = 'step-card';
      const statusSpan = stage.querySelector('.step-status');
      statusSpan.textContent = 'PENDING';
      statusSpan.className = 'step-status status-pending';
      
      const desc = stage.querySelector('.step-desc');
      if (key === 'upload') desc.textContent = 'Uploads file to backend as memory buffer.';
      if (key === 'parse') desc.textContent = 'Backend reads workbook and converts first sheet into JSON objects in-memory.';
      if (key === 'map') desc.textContent = 'Validates structure and maps columns dynamically (Pincode, State, District, Office).';
      if (key === 'db') desc.textContent = 'Executes database bulk insertions inside a single transaction for O(N) write efficiency.';
    });
  }

  // Update Specific Timeline Stage
  function updateTimelineStage(stageKey, status, detailText = '') {
    const stage = stages[stageKey];
    if (!stage) return;

    stage.className = `step-card ${status}`;
    const statusSpan = stage.querySelector('.step-status');
    statusSpan.textContent = status.toUpperCase();
    statusSpan.className = `step-status status-${status}`;
    
    if (detailText) {
      stage.querySelector('.step-desc').textContent = detailText;
    }
  }

  // File Selector Events
  dropZone.addEventListener('click', () => {
    if (!isUploading) fileInput.click();
  });

  fileInput.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      handleFileSelected(e.target.files[0]);
    }
  });

  // Drag and Drop Handlers
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!isUploading) dropZone.classList.add('dragover');
  });

  dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('dragover');
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    
    if (!isUploading && e.dataTransfer.files.length > 0) {
      handleFileSelected(e.dataTransfer.files[0]);
    }
  });

  // Handle File Selection
  function handleFileSelected(file) {
    // Validate Extension
    const fileExt = file.name.split('.').pop().toLowerCase();
    if (fileExt !== 'xlsx') {
      addAdminLog('Invalid file format. Please upload an Excel sheet (.xlsx).', 'error');
      selectedFile = null;
      uploadBtn.disabled = true;
      selectedFileContainer.innerHTML = '';
      return;
    }

    selectedFile = file;
    uploadBtn.disabled = false;
    
    const sizeKB = (file.size / 1024).toFixed(1);
    
    selectedFileContainer.innerHTML = `
      <div class="selected-file-card">
        <div class="file-info">
          <i class="fa-solid fa-file-excel"></i>
          <div>
            <strong>${file.name}</strong>
            <div style="font-size: 0.75rem; color: var(--text-muted);">${sizeKB} KB</div>
          </div>
        </div>
        <button type="button" class="remove-file-btn" id="removeFileBtn" title="Remove File">
          <i class="fa-solid fa-circle-xmark"></i>
        </button>
      </div>
    `;
    
    addAdminLog(`File selected: "${file.name}" (${sizeKB} KB). Ready to import.`, 'info');

    // Add remove file listener
    document.getElementById('removeFileBtn').addEventListener('click', () => {
      selectedFile = null;
      uploadBtn.disabled = true;
      selectedFileContainer.innerHTML = '';
      fileInput.value = '';
      addAdminLog('File removed.', 'info');
      resetTimeline();
    });
  }

  // Upload Form Submit
  uploadForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isUploading || !selectedFile) return;

    isUploading = true;
    uploadBtn.disabled = true;
    if (document.getElementById('removeFileBtn')) {
      document.getElementById('removeFileBtn').disabled = true;
      document.getElementById('removeFileBtn').style.opacity = '0.3';
    }

    addAdminLog('Starting import pipeline...', 'info');
    resetTimeline();

    // Start Stage 1: Upload
    updateTimelineStage('upload', 'active');
    addAdminLog('Uploading file buffer to server...', 'info');

    const formData = new FormData();
    formData.append('file', selectedFile);

    try {
      const response = await fetch('/api/admin/upload-excel', {
        method: 'POST',
        body: formData
      });

      const data = await response.json();

      // Print backend logs to console
      if (data.logs && Array.isArray(data.logs)) {
        data.logs.forEach(log => {
          let logType = 'info';
          if (log.status === 'Success' || log.status === 'Passed') logType = 'success';
          if (log.status === 'Failed' || log.status === 'Error') logType = 'error';
          if (log.status === 'Miss' || log.status === 'NoRecord') logType = 'warning';
          
          addAdminLog(`[Server] ${log.step}: ${log.message}`, logType);
        });
      }

      if (!response.ok || !data.success) {
        throw new Error(data.message || 'Excel import failed.');
      }

      // Successful Import
      updateTimelineStage('upload', 'success', `File buffer uploaded successfully.`);
      updateTimelineStage('parse', 'success', `Parsed sheet in ${data.metrics.parseTimeMs} ms.`);
      updateTimelineStage('map', 'success', `Validated column structures successfully.`);
      updateTimelineStage('db', 'success', `Bulk imported ${data.uniquePincodesCount} PIN codes in ${data.metrics.dbWriteTimeMs} ms.`);

      addAdminLog(`SUCCESS: ${data.message}`, 'success');
      addAdminLog(`Import summary: ${data.uniquePincodesCount} PIN codes imported, ${data.skippedRowsCount} invalid rows skipped.`, 'system');

      // Refresh Stats
      await loadStats();

      // Clear selection
      selectedFile = null;
      selectedFileContainer.innerHTML = '';
      fileInput.value = '';

    } catch (err) {
      console.error(err);
      addAdminLog(`Import failed: ${err.message}`, 'error');
      
      // Update failing stages
      if (err.message.includes('No file') || err.message.includes('upload')) {
        updateTimelineStage('upload', 'failed', err.message);
        updateTimelineStage('parse', 'pending');
        updateTimelineStage('map', 'pending');
        updateTimelineStage('db', 'pending');
      } else if (err.message.includes('empty') || err.message.includes('sheet')) {
        updateTimelineStage('upload', 'success');
        updateTimelineStage('parse', 'failed', err.message);
        updateTimelineStage('map', 'pending');
        updateTimelineStage('db', 'pending');
      } else if (err.message.includes('headers') || err.message.includes('column')) {
        updateTimelineStage('upload', 'success');
        updateTimelineStage('parse', 'success');
        updateTimelineStage('map', 'failed', err.message);
        updateTimelineStage('db', 'pending');
      } else {
        updateTimelineStage('upload', 'success');
        updateTimelineStage('parse', 'success');
        updateTimelineStage('map', 'success');
        updateTimelineStage('db', 'failed', err.message);
      }
    } finally {
      isUploading = false;
      uploadBtn.disabled = true;
    }
  });
});
