document.addEventListener('DOMContentLoaded', () => {
  // DOM Elements
  const pincodeInput = document.getElementById('pincode');
  const digitCounter = document.getElementById('digitCounter');
  const statusIndicator = document.getElementById('statusIndicator');
  const pincodeError = document.getElementById('pincodeError');
  const pincodeWrapper = document.querySelector('.pincode-input-wrapper');
  
  // New Result Elements
  const resultContainer = document.getElementById('resultContainer');
  const resultStatusBadge = document.getElementById('resultStatusBadge');
  const resultStatusIcon = document.getElementById('resultStatusIcon');
  const resultStatusText = document.getElementById('resultStatusText');
  const resState = document.getElementById('resState');
  const resDistrict = document.getElementById('resDistrict');
  const resCity = document.getElementById('resCity');
  const resCountry = document.getElementById('resCountry');
  
  const poLabel = document.getElementById('poLabel');
  const postOfficeSelect = document.getElementById('postOffice');
  const poWrapper = document.getElementById('poWrapper');
  
  const consoleBody = document.getElementById('consoleBody');
  const clearLogsBtn = document.getElementById('clearLogsBtn');
  
  // Stat Badges
  const lastLatency = document.getElementById('lastLatency');
  const sourceBadge = document.getElementById('sourceBadge');

  // Step Elements
  const steps = {
    format: document.getElementById('step-format'),
    local: document.getElementById('step-local'),
    fallback: document.getElementById('step-fallback'),
    cache: document.getElementById('step-cache')
  };

  let debounceTimer = null;
  let isFetching = false;

  // Helper: Get Current Timestamp String
  function getTimestamp() {
    const now = new Date();
    return now.toTimeString().split(' ')[0];
  }

  // Helper: Append a Log to the Console Terminal
  function addLog(msg, type = 'info') {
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
    
    consoleBody.appendChild(entry);
    consoleBody.scrollTop = consoleBody.scrollHeight;
  }

  // Clear Logs
  clearLogsBtn.addEventListener('click', () => {
    consoleBody.innerHTML = `
      <div class="log-entry system">
        <span class="log-time">[${getTimestamp()}]</span>
        <span class="log-msg"><i class="fa-solid fa-info-circle text-blue"></i> Terminal logs cleared. System active.</span>
      </div>
    `;
    addLog('Waiting for input...', 'info');
  });

  // Reset Timeline Steps
  function resetTimeline() {
    Object.keys(steps).forEach(key => {
      const step = steps[key];
      step.className = 'step-card';
      const statusSpan = step.querySelector('.step-status');
      statusSpan.textContent = 'PENDING';
      statusSpan.className = 'step-status status-pending';
      
      const desc = step.querySelector('.step-desc');
      if (key === 'format') desc.textContent = 'Backend checks if PIN matches exactly 6 numeric digits and does not start with 0.';
      if (key === 'local') desc.textContent = 'Backend queries the indexed local SQLite database for direct hits (O(log N) speed).';
      if (key === 'fallback') desc.textContent = 'Executed only on Cache Miss. Fetches fresh postal records from India Post API.';
      if (key === 'cache') desc.textContent = 'Automatically saves India Post API records locally so future requests hit local DB instantly.';
    });
  }

  // Update Specific Step Visuals
  function updateTimelineStep(stepKey, status, detailText = '') {
    const step = steps[stepKey];
    if (!step) return;

    step.className = `step-card ${status}`;
    const statusSpan = step.querySelector('.step-status');
    statusSpan.textContent = status.toUpperCase();
    statusSpan.className = `step-status status-${status}`;
    
    if (detailText) {
      step.querySelector('.step-desc').textContent = detailText;
    }
  }

  // Reset Result Card Fields
  function resetResultCard() {
    resultContainer.style.display = 'none';
    resState.textContent = '-';
    resDistrict.textContent = '-';
    resCity.textContent = '-';
    resCountry.textContent = '-';
    
    poLabel.textContent = 'Post Offices / Areas';
    postOfficeSelect.innerHTML = '<option value="" disabled selected>Areas in this PIN code</option>';
    postOfficeSelect.disabled = true;
    poWrapper.classList.add('disabled-wrapper');
  }

  // Main Validator API Call
  async function validatePINCode(pincode) {
    if (isFetching) return;
    isFetching = true;

    addLog(`Validating PIN code: ${pincode}...`, 'info');
    
    // Clear old status
    pincodeWrapper.classList.remove('success', 'error');
    pincodeWrapper.classList.add('loading');
    pincodeError.style.display = 'none';
    
    resetTimeline();
    resetResultCard();

    // Step 1 active
    updateTimelineStep('format', 'active');
    addLog('Executing Stage 1: Format verification...', 'info');

    try {
      const response = await fetch(`/api/validate/${pincode}`);
      const data = await response.json();

      // Print backend execution steps directly in logs
      if (data.logs && Array.isArray(data.logs)) {
        data.logs.forEach(log => {
          let logType = 'info';
          if (log.status === 'Passed' || log.status === 'Hit' || log.status === 'Success') logType = 'success';
          if (log.status === 'Failed' || log.status === 'Error') logType = 'error';
          if (log.status === 'Miss' || log.status === 'NoRecord') logType = 'warning';
          
          addLog(`[Backend] ${log.step}: ${log.message}`, logType);
        });
      }

      if (!response.ok || !data.success) {
        throw new Error(data.message || 'Verification failed');
      }

      // 1. Success - Code is RIGHT
      pincodeWrapper.classList.remove('loading');
      pincodeWrapper.classList.add('success');

      // Populate & Display Results
      resultContainer.style.display = 'flex';
      
      // Right PIN code badge
      resultStatusBadge.className = 'result-status-badge right';
      resultStatusIcon.className = 'fa-solid fa-circle-check';
      resultStatusText.textContent = 'RIGHT PIN CODE';

      resState.textContent = data.state;
      resDistrict.textContent = data.district;
      resCity.textContent = data.city;
      resCountry.textContent = data.country || 'India';

      // Areas/Post Office dropdown
      poLabel.textContent = `Post Offices / Areas (${data.post_offices.length})`;
      postOfficeSelect.innerHTML = '<option value="" disabled selected>Areas in this PIN code</option>';
      data.post_offices.forEach(po => {
        const option = document.createElement('option');
        option.value = po.name;
        option.textContent = `${po.name} (${po.delivery_status || 'Non-Delivery'})`;
        postOfficeSelect.appendChild(option);
      });
      postOfficeSelect.disabled = false;
      poWrapper.classList.remove('disabled-wrapper');

      // Update metrics badges
      lastLatency.textContent = `${data.metrics.totalTimeMs} ms`;
      
      if (data.source === 'seed') {
        sourceBadge.innerHTML = '<span class="text-blue">LOCAL SEED</span>';
        updateTimelineStep('format', 'success', 'Passed: Valid structure.');
        updateTimelineStep('local', 'success', `Hit: Loaded from pre-populated seeds (${data.metrics.localLookupTimeMs} ms).`);
        updateTimelineStep('fallback', 'pending', 'Skipped: Not needed (Local Hit).');
        updateTimelineStep('cache', 'pending', 'Skipped: Already cached.');
        
        addLog(`PIN "${pincode}" matches seeded record. RIGHT status confirmed.`, 'success');
      } else if (data.source === 'api_cached') {
        sourceBadge.innerHTML = '<span class="text-orange">API CACHED</span>';
        updateTimelineStep('format', 'success', 'Passed: Valid structure.');
        updateTimelineStep('local', 'warning', `Miss: Not in local DB (${data.metrics.localLookupTimeMs} ms).`);
        updateTimelineStep('fallback', 'success', `Hit: Validated via India Post API (${data.metrics.apiCallTimeMs} ms).`);
        updateTimelineStep('cache', 'success', `Success: Auto-cached in local DB in ${data.metrics.dbWriteTimeMs} ms.`);
        
        addLog(`PIN "${pincode}" validated via India Post API. Saved to local DB cache.`, 'success');
      } else {
        sourceBadge.innerHTML = '<span class="text-blue">LOCAL CACHE</span>';
        updateTimelineStep('format', 'success', 'Passed: Valid structure.');
        updateTimelineStep('local', 'success', `Hit: Served from local cache in ${data.metrics.localLookupTimeMs} ms.`);
        updateTimelineStep('fallback', 'pending', 'Skipped: Local cache hit.');
        updateTimelineStep('cache', 'pending', 'Skipped: Already cached.');
        
        addLog(`PIN "${pincode}" found in cache. RIGHT status confirmed.`, 'success');
      }

    } catch (err) {
      // 2. Failure - Code is WRONG
      pincodeWrapper.classList.remove('loading');
      pincodeWrapper.classList.add('error');
      
      // Open result card to display WRONG PIN code status
      resultContainer.style.display = 'flex';
      resultStatusBadge.className = 'result-status-badge wrong';
      resultStatusIcon.className = 'fa-solid fa-circle-xmark';
      resultStatusText.textContent = 'WRONG PIN CODE';

      // Set fields to error
      resState.textContent = 'N/A';
      resDistrict.textContent = 'N/A';
      resCity.textContent = 'N/A';
      resCountry.textContent = 'N/A';
      
      poLabel.textContent = 'Post Offices / Areas';
      postOfficeSelect.innerHTML = '<option value="" disabled selected>No areas found</option>';
      postOfficeSelect.disabled = true;
      poWrapper.classList.add('disabled-wrapper');

      pincodeError.textContent = err.message;
      pincodeError.style.display = 'block';
      
      lastLatency.textContent = 'Error';
      sourceBadge.innerHTML = '<span class="text-red">FAILED</span>';

      // Update Timeline Steps
      if (err.message.includes('format') || err.message.includes('digits')) {
        updateTimelineStep('format', 'failed', 'Format check failed: Must be 6 digits and start with 1-9.');
        updateTimelineStep('local', 'pending');
        updateTimelineStep('fallback', 'pending');
        updateTimelineStep('cache', 'pending');
      } else {
        updateTimelineStep('format', 'success');
        updateTimelineStep('local', 'warning', 'Miss: PIN not found in database.');
        updateTimelineStep('fallback', 'failed', `Failed: India Post API returned: "${err.message}"`);
        updateTimelineStep('cache', 'pending');
      }

      addLog(`Validation failed: PIN "${pincode}" is WRONG. Details: ${err.message}`, 'error');
    } finally {
      isFetching = false;
    }
  }

  // Input listener
  pincodeInput.addEventListener('input', (e) => {
    let value = e.target.value.replace(/\D/g, ''); // Numbers only
    if (value.length > 6) value = value.substring(0, 6);
    
    e.target.value = value;
    digitCounter.textContent = `${value.length}/6`;
    
    if (debounceTimer) clearTimeout(debounceTimer);

    if (value.length === 6) {
      addLog(`Debounce active: Validating in 450ms...`, 'info');
      debounceTimer = setTimeout(() => {
        validatePINCode(value);
      }, 450);
    } else {
      pincodeWrapper.classList.remove('success', 'error', 'loading');
      pincodeError.style.display = 'none';
      resetResultCard();
      resetTimeline();
      
      if (value.length > 0) {
        updateTimelineStep('format', 'active');
      }
    }
  });
});
