// Global Error Diagnostic Handler
window.onerror = function(message, source, lineno, colno, error) {
  console.error("시스템 오류 감지:\n메시지: " + message + "\n라인: " + lineno + "\n파일: " + source);
  return false;
};

// Firebase Configuration
const firebaseConfig = {
  apiKey: "AIzaSyAnq9FVL93HQQX2w-CjFpN-bd02GnZSaw8",
  authDomain: "dongho-mes.firebaseapp.com",
  projectId: "dongho-mes",
  storageBucket: "dongho-mes.firebasestorage.app",
  messagingSenderId: "862578089977",
  appId: "1:862578089977:web:ae6de52415c1966e512728",
  measurementId: "G-MNKSBCV021"
};

// Initialize Firebase
firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();

// Force standard HTTPS long-polling to bypass WebSocket/gRPC blocks in restricted networks (like Naver App or firewalls)
try {
  db.settings({
    experimentalForceLongPolling: true
  });
  console.log("Firestore long-polling forced successfully.");
} catch (e) {
  console.warn("Firestore settings already configured or failed:", e);
}

// Global State Object
const state = {
  map: null,
  theme: 'light',
  warehouseLocation: [37.00413, 127.5568], // 충북 음성군 금왕읍 금일로284번길 12 ((주)동호산업 본사 - 구글지도 기준)
  warehouseMarker: null,
  clients: [], // Loaded from Firestore
  orders: [],  // Loaded from Firestore
  selectedClientId: null,
  selectedOrderId: null,
  activeTab: 'panel-clients', // panel-clients, panel-orders
  currentUser: null, // Logged in operator
  orderStatusFilter: 'all',
  orderLineFilter: 'all',
  reportLineFilter: 'all',
  
  // Simulation animations variables
  deliveryTruckMarker: null,
  deliveryRouteLine: null,
  deliverySimulationInterval: null,
  
  // Pending click-to-register state
  isCapturingMapClick: false,
  
  // Firestore real-time unsubscribe handles
  unsubscribeClients: null,
  unsubscribeOrders: null,
  unsubscribeUsers: null,
  unsubscribeUserDoc: null,
  unsubscribeColors: null,
  usersList: [],
  colors: [], // Loaded from Firestore
  editingClientId: null,
  editingOrderId: null,
  previewMarker: null,
  productionReportInterval: null,
  deliveryReportInterval: null,
  scheduleLineFilter: 'SB2라인',
  activeStatementSupplier: null,
  activeStatementClient: null,
  activeStatementItems: null,
  savedSchedules: [],
  selectedScheduleId: 'current'
};

// Initialize Application
document.addEventListener('DOMContentLoaded', () => {
  initMap();
  initAppEventListeners();
  initTabNavigation();
  initAuthCheck();
  initChatbot();
  lucide.createIcons();
});

function saveClients() {
  state.clients.forEach(client => {
    // Exclude the marker object which contains circular references
    const { marker, ...clean } = client;
    db.collection('clients').doc(client.id).set(clean)
      .catch(err => console.error("Error setting client:", err));
  });
}

function saveOrders() {
  state.orders.forEach(order => {
    db.collection('orders').doc(order.id).set(order)
      .catch(err => console.error("Error setting order:", err));
  });
}

// Initialize Leaflet Map
function initMap() {
  state.map = L.map('map', {
    zoomControl: false,
    attributionControl: true
  }).setView(state.warehouseLocation, 14);

  // Set up Map Tile Layers (Standard OpenStreetMap)
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(state.map);

  // Render Central Warehouse (Source of deliveries)
  const whIcon = L.divIcon({
    html: '<div class="warehouse-marker-inner"><i data-lucide="warehouse" style="width:18px;height:18px;"></i></div>',
    className: 'warehouse-marker',
    iconSize: [36, 36],
    iconAnchor: [18, 18]
  });
  
  state.warehouseMarker = L.marker(state.warehouseLocation, { icon: whIcon }).addTo(state.map)
    .bindPopup(`
      <div style="font-family: 'Inter', sans-serif; min-width: 220px; line-height: 1.6;">
        <b style="font-size: 1.05rem; color: #10b981;">🏭 (주)동호산업</b>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 6px 0;">
        <div style="font-size: 0.82rem; color: #374151;">
          <div>📍 충북 음성군 금왕읍 금일로284번길 12</div>
          <div style="margin-top:4px;">📞 전화: <a href="tel:043-878-6224" style="color:#2563eb; text-decoration:none; font-weight:600;">043-878-6224</a></div>
          <div style="margin-top:4px;">👤 대표자: <b>최진호</b></div>
          <div style="margin-top:4px;">💳 사업자번호: <b>202-87-00266</b></div>
          <div style="margin-top:6px; border-top: 1px dashed #e5e7eb; padding-top: 6px;">📝 <a href="https://blog.naver.com/dongho_ind" target="_blank" style="color:#2563eb; text-decoration:none;">네이버 블로그 바로가기</a></div>
        </div>
      </div>
    `);

  // Render Client Pins
  renderClientMarkers();

  // Map Click Listener (either to register a client at coordinates or normal dismissals)
  state.map.on('click', async (e) => {
    if (state.isCapturingMapClick) {
      // Prefill coordinates and slide form panel
      document.getElementById('client-lat').value = e.latlng.lat;
      document.getElementById('client-lng').value = e.latlng.lng;
      
      // Auto-geocode location memo
      document.getElementById('client-memo').placeholder = '주소를 변환하는 중...';
      const address = await reverseGeocode(e.latlng.lat, e.latlng.lng);
      document.getElementById('client-memo').value = address;
      document.getElementById('client-memo').placeholder = '거래처 주소 혹은 배송 시 특이사항 기입';

      showPanel('panel-add-client');
      state.isCapturingMapClick = false;
      showToast('좌표가 캡처되었습니다. 명칭과 정보를 기입하세요.', 'success');
    }
  });

  // Fit bounds to cover all markers
  recenterMapBounds();
}

// Helper to center map view checking all markers
function recenterMapBounds() {
  const points = [state.warehouseLocation];
  state.clients.forEach(c => points.push([c.lat, c.lng]));
  
  if (state.map) {
    state.map.fitBounds(points, { padding: [50, 50] });
  }
}

// Reverse Geocoding using free Nominatim API
async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`, {
      headers: { 'Accept-Language': 'ko' }
    });
    const data = await res.json();
    return data.display_name || `위도: ${lat.toFixed(4)}, 경도: ${lng.toFixed(4)}`;
  } catch (err) {
    return `위도: ${lat.toFixed(4)}, 경도: ${lng.toFixed(4)}`;
  }
}

// Geocoding using free Nominatim API
async function geocodeAddress(address) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(address)}&limit=1`, {
      headers: { 'Accept-Language': 'ko' }
    });
    const data = await res.json();
    if (data && data.length > 0) {
      return {
        lat: parseFloat(data[0].lat),
        lng: parseFloat(data[0].lon),
        displayName: data[0].display_name
      };
    }
    return null;
  } catch (err) {
    console.error("Geocoding error:", err);
    return null;
  }
}

// Render Client Markers on Map
function renderClientMarkers() {
  // Clean existing markers
  state.clients.forEach(client => {
    if (client.marker) {
      state.map.removeLayer(client.marker);
    }
  });

  state.clients.forEach(client => {
    const activeOrders = state.orders.filter(o => o.clientId === client.id && o.status !== 'completed');
    const hasActiveOrders = activeOrders.length > 0;

    const clientIcon = L.divIcon({
      html: `<div class="client-marker-inner ${hasActiveOrders ? 'has-orders' : ''}">
               <i data-lucide="store" style="width: 16px; height: 16px;"></i>
             </div>`,
      className: 'client-marker',
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    });

    client.marker = L.marker([client.lat, client.lng], { icon: clientIcon }).addTo(state.map);
    
    // Bind click event on map marker to open Client details
    client.marker.on('click', () => {
      openClientDetails(client.id);
    });

    // Simple tooltip showing client name
    client.marker.bindTooltip(client.name || client.clientName || '거래처', {
      permanent: false,
      direction: 'top',
      offset: [0, -10]
    });
  });

  lucide.createIcons();
}

// Tab navigation handler
function initTabNavigation() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      // Remove active classes
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const targetPanel = btn.dataset.tab;
      state.activeTab = targetPanel;
      showPanel(targetPanel);

      if (targetPanel === 'panel-clients') {
        renderClients();
      } else if (targetPanel === 'panel-orders') {
        renderOrders();
      } else if (targetPanel === 'panel-approvals') {
        renderUserApprovals();
      }
    });
  });
}

// Draw Client Lists in Side panel
function renderClients() {
  const container = document.getElementById('client-list-container');
  const emptyMessage = document.getElementById('client-empty');
  
  // Clear lists excluding empty placeholders
  container.querySelectorAll('.client-card').forEach(el => el.remove());

  const searchInput = document.getElementById('search-client-input');
  const query = searchInput ? searchInput.value.trim() : '';

  // Filter clients based on search query (ONLY matches client name)
  const filteredClients = state.clients.filter(client => {
    if (!query) return true;

    // Normalize strings and strip all whitespace for highly tolerant search
    const cleanQuery = query.replace(/\s+/g, '').toLowerCase().normalize('NFC');
    const cleanName = (client.name || client.clientName || '').replace(/\s+/g, '').toLowerCase().normalize('NFC');

    return cleanName.includes(cleanQuery);
  });

  if (filteredClients.length === 0) {
    emptyMessage.style.display = 'flex';
    const emptyText = emptyMessage.querySelector('p');
    if (query && emptyText) {
      emptyText.innerHTML = `검색 결과가 없습니다.<br>'${query}' 검색어를 확인해 주세요.`;
    } else if (emptyText) {
      emptyText.innerHTML = `등록된 거래처가 없습니다.<br>위의 버튼이나 지도를 클릭하여 추가하세요.`;
    }
    return;
  }
  
  emptyMessage.style.display = 'none';

  filteredClients.forEach(client => {
    const activeOrders = state.orders.filter(o => o.clientId === client.id && o.status !== 'completed');
    const totalActiveOrders = activeOrders.length;

    const card = document.createElement('div');
    card.className = 'client-card';
    card.innerHTML = `
      <div class="client-meta">
        <span class="client-name">${client.name || client.clientName || '이름 없음'}</span>
        <span class="client-details">${client.owner || '미지정 대표'} | ${client.phone}</span>
      </div>
      ${totalActiveOrders > 0 ? `<span class="client-stats">${totalActiveOrders} 건</span>` : ''}
    `;

    // Click triggers detailing
    card.addEventListener('click', () => {
      openClientDetails(client.id);
      // Pan map to client location
      state.map.setView([client.lat, client.lng], 15);
    });

    container.insertBefore(card, document.getElementById('client-empty').nextSibling);
  });
}

// Open Client Detail Panel
function openClientDetails(clientId) {
  state.selectedClientId = clientId;
  const client = state.clients.find(c => c.id === clientId);
  if (!client) return;

  document.getElementById('detail-client-title').textContent = client.name || client.clientName || '거래처 정보';
  document.getElementById('detail-client-owner').textContent = client.owner || '기입 정보 없음';
  document.getElementById('detail-client-phone').textContent = client.phone;
  document.getElementById('detail-client-memo').textContent = client.memo || '기입 정보 없음';

  state.activeTab = 'panel-client-detail';
  showPanel('panel-client-detail');
}

// Open Client Orders Panel
function openClientOrders(clientId) {
  state.selectedClientId = clientId;
  const client = state.clients.find(c => c.id === clientId);
  if (!client) return;

  document.getElementById('orders-client-subtitle').textContent = client.name || client.clientName || '거래처';

  renderClientSpecificOrders(clientId);
  state.activeTab = 'panel-client-orders';
  showPanel('panel-client-orders');
}

// Render order list sub-table for specific client
function renderClientSpecificOrders(clientId) {
  const container = document.getElementById('client-orders-list');
  container.innerHTML = '';

  const specificOrders = state.orders.filter(o => o.clientId === clientId);

  if (specificOrders.length === 0) {
    container.innerHTML = '<div class="empty-list" style="padding: 20px 0;"><p>접수된 오더 내역이 없습니다.</p></div>';
    return;
  }

  specificOrders.forEach(order => {
    const item = document.createElement('div');
    item.className = 'order-card';
    item.style.padding = '10px 12px';
    item.innerHTML = `
      <div class="order-header" style="margin-bottom:4px; display:flex; justify-content:space-between; align-items:center;">
        <div>
          <span class="order-id" style="font-size:0.7rem;">${order.id}</span>
          <span class="status-badge ${order.status}" style="font-size:0.6rem; padding: 2px 6px; margin-left: 6px;">
            ${getStatusKorean(order.status)}
          </span>
        </div>
        <button class="edit-order-btn" style="background:none; border:none; color:var(--text-muted); padding:2px; cursor:pointer;" title="오더 수정">
          <i data-lucide="edit-3" style="width:14px; height:14px;"></i>
        </button>
      </div>
      <span class="product-name" style="font-size:0.82rem;">${order.productName}</span>
      <div class="order-meta" style="font-size:0.7rem; margin-top:2px;">
        <span>수량: ${order.fabricQty}롤</span>
        <span>${order.date}</span>
      </div>
    `;

    // Click handler to open full Order details
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      openOrderDetail(order.id);
    });

    // Click handler for Edit button
    const editBtn = item.querySelector('.edit-order-btn');
    if (editBtn) {
      if (order.status === 'pending') {
        editBtn.style.color = 'var(--accent-cyan)';
      } else {
        editBtn.style.color = 'rgba(255, 255, 255, 0.15)';
        editBtn.style.cursor = 'not-allowed';
      }
      
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (order.status === 'pending') {
          openEditOrderForm(order.id);
        } else {
          showToast('생산중 이거나 생산완료된 오더 입니다.', 'warning');
        }
      });
    }

    container.appendChild(item);
  });
  lucide.createIcons();
}

// Render Global Orders List
function renderOrders(statusFilter = null) {
  const container = document.getElementById('order-list-container');
  const emptyMessage = document.getElementById('order-empty');

  // If statusFilter is provided, update state status filter
  if (statusFilter !== null) {
    state.orderStatusFilter = statusFilter;
  }

  // Clear list excluding placeholder
  container.querySelectorAll('.order-card').forEach(el => el.remove());

  let filteredOrders = state.orders;

  // Apply Status Filter
  if (state.orderStatusFilter && state.orderStatusFilter !== 'all') {
    if (state.orderStatusFilter === 'shipped') {
      filteredOrders = filteredOrders.filter(o => o.status === 'shipped' || o.status === 'shipping_pending');
    } else {
      filteredOrders = filteredOrders.filter(o => o.status === state.orderStatusFilter);
    }
  }

  // Apply Line Filter
  if (state.orderLineFilter && state.orderLineFilter !== 'all') {
    filteredOrders = filteredOrders.filter(o => (o.productionLine || 'SB2라인') === state.orderLineFilter);
  }

  // Sort orders professionally: active production -> pending (by queueOrder) -> shipping pending -> shipped -> completed
  filteredOrders.sort((a, b) => {
    const statusPriority = {
      'production': 1,
      'pending': 2,
      'shipping_pending': 3,
      'shipped': 4,
      'completed': 5
    };
    const priA = statusPriority[a.status] || 99;
    const priB = statusPriority[b.status] || 99;
    if (priA !== priB) {
      return priA - priB;
    }
    
    if (a.status === 'pending' && b.status === 'pending') {
      const qA = a.queueOrder !== undefined ? a.queueOrder : 999999;
      const qB = b.queueOrder !== undefined ? b.queueOrder : 999999;
      if (qA !== qB) return qA - qB;
      return new Date(a.date) - new Date(b.date) || a.id.localeCompare(b.id);
    }
    
    return new Date(b.date) - new Date(a.date) || b.id.localeCompare(a.id);
  });

  if (filteredOrders.length === 0) {
    emptyMessage.style.display = 'flex';
    return;
  }

  emptyMessage.style.display = 'none';

  filteredOrders.forEach(order => {
    const card = document.createElement('div');
    card.className = 'order-card';
    const lineBadge = `<span class="line-badge" style="margin-left: 6px; font-weight: 700; font-size: 0.65rem; color: var(--accent-cyan); background: rgba(0, 240, 255, 0.04); border: 1px solid rgba(0, 240, 255, 0.12); padding: 1px 6px; border-radius: 6px; vertical-align: middle;">${order.productionLine || 'SB2라인'}</span>`;
    card.innerHTML = `
      <div class="order-header">
        <div>
          <span class="order-id">${order.id}</span>
          ${lineBadge}
        </div>
        <span class="status-badge ${order.status}">${getStatusKorean(order.status)}</span>
      </div>
      <span class="product-name">${order.productName}</span>
      <div class="order-meta">
        <span class="client-name-tag"><i data-lucide="store"></i> ${order.clientName}</span>
        <span>수량: ${order.fabricQty}롤 | ${order.date}</span>
      </div>
    `;

    card.addEventListener('click', () => {
      openOrderDetail(order.id);
    });

    container.appendChild(card);
  });

  lucide.createIcons();
}

// Open Order Detail Panel
function openOrderDetail(orderId) {
  state.selectedOrderId = orderId;
  const order = state.orders.find(o => o.id === orderId);
  if (!order) return;

  document.getElementById('detail-order-id').textContent = order.id;
  document.getElementById('detail-order-client').textContent = order.clientName;
  document.getElementById('detail-order-product-name').textContent = order.productName;
  document.getElementById('detail-order-date').textContent = order.date;
  document.getElementById('detail-order-creator').textContent = order.createdBy || '미기록';

  // Spec table metrics
  document.getElementById('detail-spec-color').textContent = order.fabricColor;
  document.getElementById('detail-spec-gsm').textContent = `${order.fabricGsm} GSM`;
  document.getElementById('detail-spec-width').textContent = `${order.fabricWidth} mm`;
  document.getElementById('detail-spec-length').textContent = `${order.fabricLength} m`;
  document.getElementById('detail-spec-weight').textContent = `${order.fabricWeight} kg`;
  document.getElementById('detail-spec-qty').textContent = `${order.fabricQty} 롤`;

  // Due Date, Total Weight and Memo
  const defaultDueDate = order.dueDate ? order.dueDate : '미지정';
  const defaultTotalWeight = order.totalWeight ? `${order.totalWeight} kg` : `${order.fabricQty * order.fabricWeight} kg (자동)`;
  const defaultMemo = order.memo ? order.memo : '특별 요청사항 없음';

  document.getElementById('detail-order-due-date').textContent = defaultDueDate;
  document.getElementById('detail-order-total-weight').textContent = defaultTotalWeight;
  document.getElementById('detail-order-memo').textContent = defaultMemo;

  // Production line info
  const lineEl = document.getElementById('detail-spec-line');
  if (lineEl) {
    lineEl.textContent = order.productionLine || 'SB2라인';
  }

  // Production start and end times
  const operatorSuffix = order.startedBy ? ` (작업자: ${order.startedBy})` : '';
  document.getElementById('detail-order-start-time').textContent = order.productionStart
    ? `${formatToFriendlyDate(order.productionStart)}${operatorSuffix}`
    : '-';
  document.getElementById('detail-order-end-time').textContent = formatToFriendlyDate(order.productionComplete);

  // Delivery start and end times
  const deliveryStartInput = document.getElementById('detail-order-delivery-start');
  const deliveryEndInput = document.getElementById('detail-order-delivery-end');
  
  const startDateObj = parseDateStringToDate(order.deliveryStart);
  deliveryStartInput.value = startDateObj ? formatToDatetimeLocal(startDateObj) : '';

  const deliveryOperatorSpan = document.getElementById('detail-order-delivery-start-operator');
  if (deliveryOperatorSpan) {
    deliveryOperatorSpan.textContent = order.deliveryStart && order.deliveryStartedBy 
      ? `(등록자: ${order.deliveryStartedBy})` 
      : '';
  }

  const endDateObj = parseDateStringToDate(order.deliveryComplete);
  deliveryEndInput.value = endDateObj ? formatToDatetimeLocal(endDateObj) : '';

  // Status Badge UI
  const badge = document.getElementById('detail-order-status-badge');
  badge.textContent = getStatusKorean(order.status);
  badge.className = `status-badge ${order.status}`;

  // Show Edit button in order detail only if pending
  const editBtn = document.getElementById('btn-edit-order');
  if (editBtn) {
    if (order.status === 'pending') {
      editBtn.style.display = 'flex';
    } else {
      editBtn.style.display = 'none';
    }
  }

  // Populate driver and vehicle details if present
  const deliveryInfoSection = document.getElementById('detail-delivery-info-section');
  const deliveryCarInput = document.getElementById('detail-delivery-car');
  const deliveryDriverInput = document.getElementById('detail-delivery-driver');
  const deliveryPhoneInput = document.getElementById('detail-delivery-phone');

  if (deliveryInfoSection) {
    if (order.status === 'shipping_pending' || order.status === 'shipped' || order.status === 'completed') {
      deliveryInfoSection.style.display = 'flex';
      if (deliveryCarInput) deliveryCarInput.value = order.deliveryCar || '';
      if (deliveryDriverInput) deliveryDriverInput.value = order.deliveryDriver || '';
      if (deliveryPhoneInput) deliveryPhoneInput.value = order.deliveryPhone || '';
      
      const isEditable = (order.status === 'shipping_pending');
      if (deliveryCarInput) deliveryCarInput.disabled = !isEditable;
      if (deliveryDriverInput) deliveryDriverInput.disabled = !isEditable;
      if (deliveryPhoneInput) deliveryPhoneInput.disabled = !isEditable;
    } else {
      deliveryInfoSection.style.display = 'none';
    }
  }

  // Progress Bar Width Adjustment
  const progressFill = document.getElementById('order-progress-fill');
  const stops = document.querySelectorAll('.progress-stops .stop');
  stops.forEach(s => s.classList.remove('active', 'completed'));
  
  stops[0].classList.add('active'); // Pending is always active or completed
  
  if (order.status === 'pending') {
    progressFill.style.width = '0%';
  } else if (order.status === 'production') {
    progressFill.style.width = '33%';
    stops[0].classList.add('completed');
    document.getElementById('stop-production').classList.add('active');
  } else if (order.status === 'shipping_pending') {
    progressFill.style.width = '50%';
    stops[0].classList.add('completed');
    document.getElementById('stop-production').classList.add('completed');
    document.getElementById('stop-shipping').classList.add('active');
  } else if (order.status === 'shipped') {
    progressFill.style.width = '75%';
    stops[0].classList.add('completed');
    document.getElementById('stop-production').classList.add('completed');
    document.getElementById('stop-shipping').classList.add('active', 'completed');
  } else if (order.status === 'completed') {
    progressFill.style.width = '100%';
    stops[0].classList.add('completed');
    document.getElementById('stop-production').classList.add('completed');
    document.getElementById('stop-shipping').classList.add('completed');
    document.getElementById('stop-completed').classList.add('active', 'completed');
  }

  // Bind dynamic actions workflow controllers
  renderWorkflowControls(order);

  const detailModal = document.getElementById('order-detail-modal');
  if (detailModal) detailModal.classList.add('active');
}

// Render dynamic buttons based on order status workflow
function renderWorkflowControls(order) {
  const container = document.getElementById('order-workflow-controls');
  container.innerHTML = '';

  if (order.status === 'pending') {
    const btn = document.createElement('button');
    btn.className = 'primary-btn';
    btn.innerHTML = `<i data-lucide="hammer"></i> <span>생산 대기 ➔ 생산 시작</span>`;
    btn.addEventListener('click', () => {
      updateOrderStatus(order.id, 'production');
      showToast('제품 생산이 대시보드에 접수되었습니다.', 'info');
    });
    container.appendChild(btn);
  } else if (order.status === 'production') {
    const btn = document.createElement('button');
    btn.className = 'primary-btn';
    btn.innerHTML = `<i data-lucide="check-circle2"></i> <span>생산 완료 ➔ 배송 대기</span>`;
    btn.addEventListener('click', () => {
      updateOrderStatus(order.id, 'shipping_pending');
      showToast('생산 완료 처리되었습니다. 배송 정보를 등록해 주세요.', 'success');
    });
    container.appendChild(btn);
  } else if (order.status === 'shipping_pending') {
    const btn = document.createElement('button');
    btn.id = 'btn-start-delivery-simulation';
    btn.className = 'primary-btn';
    btn.style.background = 'linear-gradient(135deg, #a855f7 0%, #7e22ce 100%)';
    btn.style.border = '1px solid rgba(168, 85, 247, 0.3)';
    btn.innerHTML = `<i data-lucide="truck"></i> <span>배송 정보 등록 완료 ➔ 배송 시작</span>`;
    
    // Check initial state
    const carVal = document.getElementById('detail-delivery-car').value.trim();
    const driverVal = document.getElementById('detail-delivery-driver').value.trim();
    const phoneVal = document.getElementById('detail-delivery-phone').value.trim();
    
    if (carVal && driverVal && phoneVal) {
      btn.disabled = false;
      btn.style.opacity = '1';
      btn.style.cursor = 'pointer';
    } else {
      btn.disabled = true;
      btn.style.opacity = '0.5';
      btn.style.cursor = 'not-allowed';
    }

    btn.addEventListener('click', () => {
      const currentCar = document.getElementById('detail-delivery-car').value.trim();
      const currentDriver = document.getElementById('detail-delivery-driver').value.trim();
      const currentPhone = document.getElementById('detail-delivery-phone').value.trim();

      if (!currentCar || !currentDriver || !currentPhone) {
        showToast('차량번호, 기사님 성명, 연락처를 모두 입력해 주세요.', 'warning');
        return;
      }

      // Update in local state and Firestore
      const idx = state.orders.findIndex(o => o.id === order.id);
      if (idx !== -1) {
        state.orders[idx].deliveryCar = currentCar;
        state.orders[idx].deliveryDriver = currentDriver;
        state.orders[idx].deliveryPhone = currentPhone;
      }
      
      startDeliverySimulation(state.orders[idx]);
    });
    
    container.appendChild(btn);
  } else if (order.status === 'shipped') {
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    div.style.padding = '10px';
    div.style.background = 'rgba(6, 182, 212, 0.05)';
    div.style.border = '1px dashed rgba(6, 182, 212, 0.2)';
    div.style.borderRadius = '12px';
    div.style.color = '#22d3ee';
    div.style.fontSize = '0.8rem';
    div.style.fontWeight = '600';
    div.style.marginBottom = '8px';
    div.innerHTML = `<span class="spinner" style="display:inline-block; margin-right:6px; animation:spin 1s linear infinite;">🔄</span> 실시간 물류 배송 시뮬레이션 구동 중...`;
    container.appendChild(div);

    const btn = document.createElement('button');
    btn.className = 'primary-btn';
    btn.innerHTML = `<i data-lucide="check-circle"></i> <span>배송 완료 처리 (즉시 완료)</span>`;
    btn.addEventListener('click', () => {
      completeDeliveryManually(order);
    });
    container.appendChild(btn);
  } else if (order.status === 'completed') {
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    div.style.padding = '10px';
    div.style.background = 'rgba(16, 185, 129, 0.05)';
    div.style.border = '1px solid rgba(16, 185, 129, 0.2)';
    div.style.borderRadius = '12px';
    div.style.color = 'var(--accent-green)';
    div.style.fontSize = '0.82rem';
    div.style.fontWeight = '700';
    div.innerHTML = `✓ 해당 부직포 주문이 안전하게 납품 완료되었습니다.`;
    container.appendChild(div);
  }

  // Append rollback button for non-pending states
  if (order.status !== 'pending') {
    const revertBtn = document.createElement('button');
    revertBtn.className = 'revert-btn';
    revertBtn.style.marginTop = '8px';
    revertBtn.innerHTML = `<i data-lucide="rotate-ccw"></i> <span>이전 단계로 되돌리기</span>`;
    revertBtn.addEventListener('click', () => {
      revertOrderStatus(order.id);
    });
    container.appendChild(revertBtn);
  }

  lucide.createIcons();
}

// Update Order status and save
function updateOrderStatus(orderId, status) {
  const idx = state.orders.findIndex(o => o.id === orderId);
  if (idx !== -1) {
    state.orders[idx].status = status;

    // Record production & delivery lifecycle timestamps as ISO strings
    if (status === 'production') {
      if (!state.orders[idx].productionStart) {
        state.orders[idx].productionStart = new Date().toISOString();
      }
      if (!state.orders[idx].startedBy) {
        const operatorName = state.currentUser ? state.currentUser.name : 'Unknown Operator';
        state.orders[idx].startedBy = operatorName;
      }
    } else if (status === 'shipping_pending') {
      if (!state.orders[idx].productionStart) {
        state.orders[idx].productionStart = new Date().toISOString();
      }
      state.orders[idx].productionComplete = new Date().toISOString();
    } else if (status === 'shipped') {
      if (!state.orders[idx].productionStart) {
        state.orders[idx].productionStart = new Date().toISOString();
      }
      if (!state.orders[idx].productionComplete) {
        state.orders[idx].productionComplete = new Date().toISOString();
      }
      state.orders[idx].deliveryStart = new Date().toISOString();
      if (!state.orders[idx].deliveryStartedBy) {
        const operatorName = state.currentUser ? state.currentUser.name : 'Unknown Operator';
        state.orders[idx].deliveryStartedBy = operatorName;
      }
    } else if (status === 'completed') {
      const now = new Date().toISOString();
      if (!state.orders[idx].productionStart) state.orders[idx].productionStart = now;
      if (!state.orders[idx].productionComplete) state.orders[idx].productionComplete = now;
      if (!state.orders[idx].deliveryStart) {
        state.orders[idx].deliveryStart = now;
        if (!state.orders[idx].deliveryStartedBy) {
          const operatorName = state.currentUser ? state.currentUser.name : 'Unknown Operator';
          state.orders[idx].deliveryStartedBy = operatorName;
        }
      }
      state.orders[idx].deliveryComplete = now;
    }

    saveOrders();
    
    // Refresh lists and markers
    renderClientMarkers();
    if (state.activeTab === 'panel-orders') {
      renderOrders();
    } else {
      renderClients();
      if (state.selectedClientId) {
        renderClientSpecificOrders(state.selectedClientId);
      }
    }
    
    // Refresh detailed panel if open
    if (state.selectedOrderId === orderId) {
      openOrderDetail(orderId);
    }
  }
}

// Revert order status step-by-step with safety confirmation
function revertOrderStatus(orderId) {
  const idx = state.orders.findIndex(o => o.id === orderId);
  if (idx === -1) return;
  const order = state.orders[idx];
  const oldStatus = order.status;

  if (oldStatus === 'production') {
    if (confirm('오더 상태를 대기(Pending) 상태로 되돌리겠습니까? 생산 시작 일시와 작업자 정보가 초기화됩니다.')) {
      order.status = 'pending';
      order.productionStart = null;
      order.startedBy = null;
      showToast('오더가 대기 상태로 되돌아갔습니다.', 'info');
    } else {
      return;
    }
  } else if (oldStatus === 'shipping_pending') {
    if (confirm('오더 상태를 생산중(Production) 상태로 되돌리겠습니까? 생산 완료 일시가 초기화됩니다.')) {
      order.status = 'production';
      order.productionComplete = null;
      showToast('오더가 생산중 상태로 되돌아갔습니다.', 'info');
    } else {
      return;
    }
  } else if (oldStatus === 'shipped') {
    if (confirm('오더 상태를 배송대기(Delivery Pending) 상태로 되돌리겠습니까? 배송 시작 일시가 초기화되고 배송 시뮬레이션이 중단됩니다.')) {
      // Clean up Leaflet delivery simulation
      if (state.deliverySimulationInterval) {
        clearInterval(state.deliverySimulationInterval);
        state.deliverySimulationInterval = null;
      }
      if (state.deliveryRouteLine) {
        state.map.removeLayer(state.deliveryRouteLine);
        state.deliveryRouteLine = null;
      }
      if (state.deliveryTruckMarker) {
        state.map.removeLayer(state.deliveryTruckMarker);
        state.deliveryTruckMarker = null;
      }

      order.status = 'shipping_pending';
      order.deliveryStart = null;
      order.deliveryStartedBy = null;
      showToast('오더가 배송대기 상태로 되돌아갔습니다.', 'info');
    } else {
      return;
    }
  } else if (oldStatus === 'completed') {
    if (confirm('오더 상태를 배송대기(Shipped) 상태로 되돌리겠습니까? 배송 완료 일시가 초기화됩니다.')) {
      order.status = 'shipped';
      order.deliveryComplete = null;
      showToast('오더가 배송대기 상태로 되돌아갔습니다.', 'info');
    } else {
      return;
    }
  }

  saveOrders();

  // Refresh UI
  renderClientMarkers();
  if (state.activeTab === 'panel-orders') {
    renderOrders();
  } else {
    renderClients();
    if (state.selectedClientId) {
      renderClientSpecificOrders(state.selectedClientId);
    }
  }

  if (state.selectedOrderId === orderId) {
    openOrderDetail(orderId);
  }
}

// Delivery Truck movement simulation (Warehouse -> Client)
function startDeliverySimulation(order) {
  const client = state.clients.find(c => c.id === order.clientId);
  if (!client) return;

  // Set state
  updateOrderStatus(order.id, 'shipped');
  showToast('중앙 물류센터에서 화물이 출고되었습니다! 배송이 시작됩니다.', 'success');

  // Close dashboard drawer on mobile so they can see the map simulation
  if (window.innerWidth <= 768) {
    // Keep sidebar minimally collapsed or keep it active but minimize it
    document.getElementById('dashboard').style.maxHeight = '150px';
  }

  const startLat = state.warehouseLocation[0];
  const startLng = state.warehouseLocation[1];
  const endLat = client.lat;
  const endLng = client.lng;

  // Clean old path routing lines if any
  if (state.deliveryRouteLine) state.map.removeLayer(state.deliveryRouteLine);
  if (state.deliveryTruckMarker) state.map.removeLayer(state.deliveryTruckMarker);

  // Draw delivery path line
  state.deliveryRouteLine = L.polyline([[startLat, startLng], [endLat, endLng]], {
    color: '#00f0ff',
    weight: 4,
    opacity: 0.8,
    className: 'route-path'
  }).addTo(state.map);

  // Center view on routes
  const bounds = L.latLngBounds([startLat, startLng], [endLat, endLng]);
  state.map.fitBounds(bounds.pad(0.25));

  // Spawn Truck Marker
  const truckIcon = L.divIcon({
    html: '<div class="truck-marker-inner"><i data-lucide="truck"></i></div>',
    className: 'truck-marker',
    iconSize: [34, 34],
    iconAnchor: [17, 17]
  });

  state.deliveryTruckMarker = L.marker([startLat, startLng], { icon: truckIcon }).addTo(state.map);
  lucide.createIcons();

  let step = 0;
  const totalSteps = 25; // 25 steps animation
  
  if (state.deliverySimulationInterval) clearInterval(state.deliverySimulationInterval);

  state.deliverySimulationInterval = setInterval(() => {
    step++;
    const t = step / totalSteps;

    // Linear interpolation coordinates
    const currLat = startLat + (endLat - startLat) * t;
    const currLng = startLng + (endLng - startLng) * t;

    // Calculate heading direction angle
    const angleRad = Math.atan2(endLng - startLng, endLat - startLat);
    const heading = (angleRad * 180 / Math.PI + 360) % 360;

    // Update truck marker coordinates
    state.deliveryTruckMarker.setLatLng([currLat, currLng]);
    state.map.panTo([currLat, currLng]);

    // Rotate truck marker element
    const element = state.deliveryTruckMarker.getElement();
    if (element) {
      const inner = element.querySelector('.truck-marker-inner');
      if (inner) inner.style.transform = `rotate(${heading}deg)`;
    }

    if (step >= totalSteps) {
      clearInterval(state.deliverySimulationInterval);
      
      // Finished simulation
      setTimeout(() => {
        // Clean map helpers
        if (state.deliveryRouteLine) state.map.removeLayer(state.deliveryRouteLine);
        if (state.deliveryTruckMarker) state.map.removeLayer(state.deliveryTruckMarker);
        state.deliveryRouteLine = null;
        state.deliveryTruckMarker = null;

        // Restore dashboard heights on mobile
        if (window.innerWidth <= 768) {
          document.getElementById('dashboard').style.maxHeight = '80dvh';
        }

        // Set status to complete
        updateOrderStatus(order.id, 'completed');
        showToast(`대형 트럭이 ${client.name}에 무사히 도착해 납품이 완료되었습니다.`, 'success');
      }, 1000);
    }
  }, 400); // 400ms speed
}

// Manually stop delivery simulation and mark as completed immediately
function completeDeliveryManually(order) {
  const client = state.clients.find(c => c.id === order.clientId);
  const targetName = client ? client.name : '거래처';

  // Stop active interval timer
  if (state.deliverySimulationInterval) {
    clearInterval(state.deliverySimulationInterval);
    state.deliverySimulationInterval = null;
  }

  // Remove leaflet simulation layers
  if (state.deliveryRouteLine) {
    state.map.removeLayer(state.deliveryRouteLine);
    state.deliveryRouteLine = null;
  }
  if (state.deliveryTruckMarker) {
    state.map.removeLayer(state.deliveryTruckMarker);
    state.deliveryTruckMarker = null;
  }

  // Restore drawer height for mobile
  if (window.innerWidth <= 768) {
    document.getElementById('dashboard').style.maxHeight = '80dvh';
  }

  updateOrderStatus(order.id, 'completed');
  showToast(`대형 트럭 배송을 완료 처리하고 ${targetName}에 무사 납품을 완료했습니다.`, 'success');
}

// Helper to map Korean colors to English codes
function getColorCode(color) {
  if (state.colors && state.colors.length > 0) {
    const found = state.colors.find(c => c.name === color);
    if (found) return found.code.toUpperCase();
  }
  
  const mapping = {
    '화이트': 'WHITE',
    '블랙': 'BLACK',
    '블루': 'BLUE',
    '그린': 'GREEN',
    '그레이': 'GRAY',
    '핑크': 'PINK',
    '옐로우': 'YELLOW'
  };
  return mapping[color] || color.toUpperCase();
}

// Convert fabric inputs to product name preview
function updateFabricNamePreview() {
  const color = document.getElementById('fabric-color').value;
  const gsm = document.getElementById('fabric-gsm').value;
  const width = document.getElementById('fabric-width').value;
  const length = document.getElementById('fabric-length').value;
  const qty = document.getElementById('fabric-qty').value;

  // Auto-calculate weight per roll (GSM * Width(mm) * Length(m) / 1000000)
  const calculatedWeight = ((parseFloat(gsm) || 0) * (parseFloat(width) || 0) * (parseFloat(length) || 0)) / 1000000;
  const weightVal = calculatedWeight.toFixed(2);
  const weightInput = document.getElementById('fabric-weight');
  if (weightInput && calculatedWeight > 0) {
    weightInput.value = weightVal;
  }

  const weight = document.getElementById('fabric-weight').value;

  // Auto-calculate total weight (Qty * Weight per roll)
  const totalWeightInput = document.getElementById('order-total-weight');
  if (totalWeightInput) {
    const totalWt = (parseFloat(qty) || 0) * (parseFloat(weight) || 0);
    totalWeightInput.value = totalWt.toFixed(2);
  }

  const normalOpt = document.getElementById('proc-normal');
  const uvOpt = document.getElementById('proc-uv');
  const hydroOpt = document.getElementById('proc-hydro');
  const flameOpt = document.getElementById('proc-flame');

  let optionCode = '';
  if (normalOpt.checked) {
    optionCode = '1';
  } else {
    if (uvOpt.checked) optionCode += '2';
    if (hydroOpt.checked) optionCode += '3';
    if (flameOpt.checked) optionCode += '4';
  }

  // If somehow all unchecked, default back to 1
  if (optionCode === '') {
    optionCode = '1';
    normalOpt.checked = true;
    normalOpt.parentElement.classList.add('checked');
  }

  const englishColor = getColorCode(color);
  const colorWithOption = `${englishColor}-${optionCode}`;

  const productCodeInput = document.getElementById('order-product-code');
  const productCode = productCodeInput ? productCodeInput.value.trim() : '부직포';
  const displayProductCode = productCode !== '' ? productCode : '부직포';

  const result = `${displayProductCode} ${colorWithOption}_${gsm}GSM_${width}mm x ${length}m (${weight}kg)`;
  document.getElementById('fabric-name-preview').textContent = result;
}

// Form panel display switcher
function showPanel(panelId) {
  document.querySelectorAll('.panel').forEach(panel => {
    panel.classList.remove('active');
  });

  const activePanel = document.getElementById(panelId);
  if (activePanel) {
    activePanel.classList.add('active');
  }

  // Auto-expand dashboard on mobile when switching panels
  const dashboard = document.getElementById('dashboard');
  if (dashboard && dashboard.classList.contains('collapsed')) {
    dashboard.classList.remove('collapsed');
    const icon = document.getElementById('toggle-dashboard-icon');
    if (icon) {
      icon.setAttribute('data-lucide', 'chevron-down');
      lucide.createIcons();
    }
  }
}

// Helper for cancel adding order & back buttons navigation
const goBackFromOrderForm = () => {
  state.editingOrderId = null;
  document.getElementById('add-order-title').textContent = "새 부직포 오더 등록";
  document.getElementById('btn-save-order').textContent = "오더 등록";
  resetOrderFormToDefaults();

  if (state.selectedOrderId) {
    openOrderDetail(state.selectedOrderId);
  } else if (state.activeTab === 'panel-client-orders') {
    openClientOrders(state.selectedClientId);
  } else if (state.selectedClientId) {
    openClientDetails(state.selectedClientId);
  } else {
    showPanel('panel-clients');
  }
};

// App event registrations
function initAppEventListeners() {
  // Edit Order button inside detail panel
  const editOrderBtn = document.getElementById('btn-edit-order');
  if (editOrderBtn) {
    editOrderBtn.addEventListener('click', () => {
      if (state.selectedOrderId) {
        openEditOrderForm(state.selectedOrderId);
      }
    });
  }

  // Recenter controls
  document.getElementById('btn-recenter').addEventListener('click', () => {
    recenterMapBounds();
    showToast('전체 물류망 보기로 지도 뷰가 조정되었습니다.', 'info');
  });

  // Dark/Light Theme selectors
  document.getElementById('btn-toggle-theme').addEventListener('click', () => {
    const body = document.body;
    const btn = document.getElementById('btn-toggle-theme');
    
    if (state.theme === 'dark') {
      state.theme = 'light';
      body.classList.add('light-theme');
      btn.innerHTML = '<i data-lucide="moon"></i>';
      showToast('라이트 테마로 변경되었습니다.', 'info');
    } else {
      state.theme = 'dark';
      body.classList.remove('light-theme');
      btn.innerHTML = '<i data-lucide="sun"></i>';
      showToast('다크 테마로 변경되었습니다.', 'info');
    }
    lucide.createIcons();
  });

  // Trigger Client Registration panel
  document.getElementById('btn-trigger-add-client').addEventListener('click', () => {
    // Reset client form fields
    document.getElementById('form-add-client').reset();
    document.getElementById('client-lat').value = '';
    document.getElementById('client-lng').value = '';
    state.editingClientId = null;
    document.getElementById('add-client-title').textContent = "거래처 신규 등록";
    document.getElementById('btn-save-client').textContent = "거래처 저장";

    // Enable map-click capturing state
    state.isCapturingMapClick = true;
    showToast('소재지 주소를 입력하고 [위치 찾기] 버튼을 누르거나, 지도 위를 클릭하여 위치를 지정하세요.', 'info');
    showPanel('panel-add-client');
  });

  // Geocode address button click listener
  const geocodeBtn = document.getElementById('btn-geocode-client');
  if (geocodeBtn) {
    geocodeBtn.addEventListener('click', async () => {
      const addressVal = document.getElementById('client-memo').value.trim();
      if (!addressVal) {
        showToast('소재지 및 메모란에 찾으실 주소를 입력해 주세요.', 'warning');
        return;
      }
      
      geocodeBtn.disabled = true;
      const originalText = geocodeBtn.innerHTML;
      geocodeBtn.innerHTML = '<i data-lucide="loader-2" class="animate-spin" style="width:16px;height:16px;margin-right:4px;"></i> 검색 중...';
      lucide.createIcons();

      const result = await geocodeAddress(addressVal);
      
      geocodeBtn.disabled = false;
      geocodeBtn.innerHTML = originalText;
      lucide.createIcons();

      if (result) {
        document.getElementById('client-lat').value = result.lat;
        document.getElementById('client-lng').value = result.lng;
        
        if (addressVal.length < 5) {
          document.getElementById('client-memo').value = result.displayName;
        }

        // Pan map to found location and draw preview marker
        if (state.map) {
          state.map.setView([result.lat, result.lng], 16);
          
          if (state.previewMarker) {
            state.map.removeLayer(state.previewMarker);
          }
          const previewIcon = L.divIcon({
            html: '<div class="client-marker-inner active" style="background:#00f0ff;box-shadow:0 0 12px #00f0ff;"><i data-lucide="map-pin" style="width:14px;height:14px;color:#000;"></i></div>',
            className: 'client-marker-preview',
            iconSize: [30, 30],
            iconAnchor: [15, 15]
          });
          state.previewMarker = L.marker([result.lat, result.lng], { icon: previewIcon }).addTo(state.map)
            .bindPopup(`<b>검색된 위치</b><br>${result.displayName}`).openPopup();
            
          lucide.createIcons();
        }

        showToast('주소 기반 위치 조회가 완료되었습니다!', 'success');
      } else {
        showToast('입력하신 주소의 위치를 찾을 수 없습니다. 주소를 다시 확인해 주세요.', 'danger');
      }
    });
  }

  // Live coordinates manual input preview mapping
  const latInput = document.getElementById('client-lat');
  const lngInput = document.getElementById('client-lng');
  
  function updatePreviewMarkerFromInputs() {
    const lat = parseFloat(latInput.value);
    const lng = parseFloat(lngInput.value);
    if (!isNaN(lat) && !isNaN(lng) && state.map) {
      state.map.setView([lat, lng], 16);
      if (state.previewMarker) {
        state.map.removeLayer(state.previewMarker);
      }
      const previewIcon = L.divIcon({
        html: '<div class="client-marker-inner active" style="background:#00f0ff;box-shadow:0 0 12px #00f0ff;"><i data-lucide="map-pin" style="width:14px;height:14px;color:#000;"></i></div>',
        className: 'client-marker-preview',
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });
      state.previewMarker = L.marker([lat, lng], { icon: previewIcon }).addTo(state.map)
        .bindPopup(`<b>입력된 위치</b><br>위도: ${lat.toFixed(4)}, 경도: ${lng.toFixed(4)}`).openPopup();
      lucide.createIcons();
    }
  }

  if (latInput && lngInput) {
    latInput.addEventListener('input', updatePreviewMarkerFromInputs);
    lngInput.addEventListener('input', updatePreviewMarkerFromInputs);
  }


  // Client search input listener
  const searchInput = document.getElementById('search-client-input');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      renderClients();
    });
  }

  // Production Line change listener to adjust max width limit
  const lineSelect = document.getElementById('order-production-line');
  const widthInput = document.getElementById('fabric-width');
  if (lineSelect && widthInput) {
    lineSelect.addEventListener('change', () => {
      if (lineSelect.value === 'SB1라인') {
        widthInput.setAttribute('max', '3500');
        if (parseInt(widthInput.value) > 3500) {
          showToast('SB1라인의 최대 폭은 3500mm입니다. 입력 폭을 조정해 주세요.', 'warning');
        }
      } else {
        widthInput.setAttribute('max', '2800');
        if (parseInt(widthInput.value) > 2800) {
          showToast('SB2라인의 최대 폭은 2800mm입니다. 입력 폭을 조정해 주세요.', 'warning');
        }
      }
    });
  }

  // Edit Client trigger
  const editClientBtn = document.getElementById('btn-edit-client');
  if (editClientBtn) {
    editClientBtn.addEventListener('click', () => {
      if (state.selectedClientId) {
        openEditClientForm(state.selectedClientId);
      }
    });
  }

  // Delivery start validation checks
  const checkDeliveryStartButtonState = () => {
    const orderId = state.selectedOrderId;
    if (!orderId) return;
    const order = state.orders.find(o => o.id === orderId);
    if (!order || order.status !== 'shipping_pending') return;

    const car = document.getElementById('detail-delivery-car').value.trim();
    const driver = document.getElementById('detail-delivery-driver').value.trim();
    const phone = document.getElementById('detail-delivery-phone').value.trim();

    const btn = document.getElementById('btn-start-delivery-simulation');
    if (btn) {
      if (car && driver && phone) {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
      } else {
        btn.disabled = true;
        btn.style.opacity = '0.5';
        btn.style.cursor = 'not-allowed';
      }
    }
  };

  const carIn = document.getElementById('detail-delivery-car');
  const driverIn = document.getElementById('detail-delivery-driver');
  const phoneIn = document.getElementById('detail-delivery-phone');
  if (carIn) carIn.addEventListener('input', checkDeliveryStartButtonState);
  if (driverIn) driverIn.addEventListener('input', checkDeliveryStartButtonState);
  if (phoneIn) phoneIn.addEventListener('input', checkDeliveryStartButtonState);

  // Close panel back triggers
  document.querySelectorAll('.btn-close-panel').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.target;
      showPanel(target);
      state.isCapturingMapClick = false;
      
      // Reset edit state
      state.editingClientId = null;
      document.getElementById('add-client-title').textContent = "거래처 신규 등록";
      document.getElementById('btn-save-client').textContent = "거래처 저장";
      document.getElementById('form-add-client').reset();

      // Clean up geocoding preview marker
      if (state.previewMarker) {
        state.map.removeLayer(state.previewMarker);
        state.previewMarker = null;
      }
      
      if (target === 'panel-clients') {
        state.selectedClientId = null;
        renderClients();
      }
    });
  });

  // Cancel order back trigger
  document.getElementById('btn-back-to-client-detail').addEventListener('click', goBackFromOrderForm);

  // Back from order detail view
  document.getElementById('btn-back-to-orders-tab').addEventListener('click', () => {
    closeOrderDetailModal();
  });

  // Delete Client trigger
  document.getElementById('btn-delete-client').addEventListener('click', () => {
    if (confirm('이 거래처를 삭제하시겠습니까? 관련 오더 내역도 모두 함께 소멸됩니다.')) {
      const id = state.selectedClientId;
      
      // Delete orders from Firestore
      const ordersToDelete = state.orders.filter(o => o.clientId === id);
      ordersToDelete.forEach(o => {
        db.collection('orders').doc(o.id).delete()
          .catch(err => console.error("Error deleting order: ", err));
      });

      // Remove map marker local instance
      const client = state.clients.find(c => c.id === id);
      if (client && client.marker) {
        state.map.removeLayer(client.marker);
      }

      // Delete client from Firestore
      db.collection('clients').doc(id).delete()
        .catch(err => console.error("Error deleting client: ", err));

      state.selectedClientId = null;
      showPanel('panel-clients');
      showToast('거래처가 물류망에서 정상 삭제되었습니다.', 'danger');
    }
  });

  // Delete Order trigger
  document.getElementById('btn-delete-order').addEventListener('click', () => {
    if (confirm('이 주문 오더를 삭제 및 취소하시겠습니까?')) {
      const id = state.selectedOrderId;
      
      // Delete order from Firestore
      db.collection('orders').doc(id).delete()
        .catch(err => console.error("Error deleting order: ", err));

      closeOrderDetailModal();
      showPanel(state.activeTab);
      showToast('오더가 정상 취소 및 소멸되었습니다.', 'danger');
    }
  });

  // Client form submit handler
  document.getElementById('form-add-client').addEventListener('submit', (e) => {
    e.preventDefault();

    const name = document.getElementById('client-name').value;
    const owner = document.getElementById('client-owner').value;
    const phone = document.getElementById('client-phone').value;
    const lat = parseFloat(document.getElementById('client-lat').value);
    const lng = parseFloat(document.getElementById('client-lng').value);
    const memo = document.getElementById('client-memo').value;

    // Prevent Leaflet crash if coordinates are missing (NaN)
    if (isNaN(lat) || isNaN(lng)) {
      showToast('지도 위에서 거래처가 위치할 장소를 마우스로 클릭하여 지정해 주세요.', 'danger');
      return;
    }

    if (state.editingClientId) {
      const updatedClient = {
        id: state.editingClientId,
        name,
        owner,
        phone,
        lat,
        lng,
        memo
      };

      db.collection('clients').doc(state.editingClientId).set(updatedClient)
        .then(() => {
          showToast('거래처 정보가 정상 수정되었습니다.', 'success');
          state.editingClientId = null;
          document.getElementById('add-client-title').textContent = "거래처 신규 등록";
          document.getElementById('btn-save-client').textContent = "거래처 저장";
          document.getElementById('form-add-client').reset();

          if (state.previewMarker) {
            state.map.removeLayer(state.previewMarker);
            state.previewMarker = null;
          }
          
          if (state.selectedClientId === updatedClient.id) {
            openClientDetails(updatedClient.id);
          } else {
            showPanel('panel-clients');
          }
        })
        .catch(err => {
          console.error("Error updating client:", err);
          showToast('거래처 정보 수정에 실패했습니다.', 'danger');
        });
    } else {
      const newClient = {
        id: `cli-${Date.now()}`,
        name,
        owner,
        phone,
        lat,
        lng,
        memo
      };

      state.clients.push(newClient);
      saveClients();

      // Reset Form
      document.getElementById('form-add-client').reset();

      if (state.previewMarker) {
        state.map.removeLayer(state.previewMarker);
        state.previewMarker = null;
      }

      // Refresh UI
      renderClientMarkers();
      renderClients();
      
      // Set clients tab as active visual state
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      const tabClientsBtn = document.getElementById('tab-clients');
      if (tabClientsBtn) tabClientsBtn.classList.add('active');
      state.activeTab = 'panel-clients';

      showPanel('panel-clients');
      showToast('새 거래처가 정상 등록 및 저장되었습니다.', 'success');
    }
  });

  // Trigger add order form helper
  const handleTriggerAddOrder = () => {
    const client = state.clients.find(c => c.id === state.selectedClientId);
    if (!client) return;

    document.getElementById('order-target-client-name').textContent = client.name || client.clientName || '거래처';
    populatePreviousOrdersList(client.id);

    // Set default due date to 7 days from today
    const dueDateInput = document.getElementById('order-due-date');
    if (dueDateInput) {
      const today = new Date();
      today.setDate(today.getDate() + 7);
      dueDateInput.value = today.toISOString().substring(0, 10);
    }

    updateFabricNamePreview();
    showPanel('panel-add-order');
  };

  // Trigger add order form
  const addOrderBtn = document.getElementById('btn-trigger-add-order');
  if (addOrderBtn) addOrderBtn.addEventListener('click', handleTriggerAddOrder);

  const addOrderFromListBtn = document.getElementById('btn-trigger-add-order-from-list');
  if (addOrderFromListBtn) addOrderFromListBtn.addEventListener('click', handleTriggerAddOrder);

  // View client specific orders list
  const viewClientOrdersBtn = document.getElementById('btn-view-client-orders');
  if (viewClientOrdersBtn) {
    viewClientOrdersBtn.addEventListener('click', () => {
      if (state.selectedClientId) {
        openClientOrders(state.selectedClientId);
      }
    });
  }

  // Back from client orders view to client details view
  const backToClientDetailFromOrdersBtn = document.getElementById('btn-back-to-client-detail-from-orders');
  if (backToClientDetailFromOrdersBtn) {
    backToClientDetailFromOrdersBtn.addEventListener('click', () => {
      if (state.selectedClientId) {
        openClientDetails(state.selectedClientId);
      }
    });
  }

  // Helper to populate previous orders in the load panel
  function populatePreviousOrdersList(clientId) {
    const container = document.getElementById('previous-orders-load-list');
    container.innerHTML = '';

    const clientOrders = state.orders.filter(o => o.clientId === clientId);

    if (clientOrders.length === 0) {
      container.innerHTML = '<div class="no-history">이전 발주 내역이 없습니다.</div>';
      return;
    }

    // Sort descending (newest first), show last 5
    const recentOrders = [...clientOrders].reverse().slice(0, 5);

    recentOrders.forEach(order => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'load-spec-btn';
      
      const specSummary = `${order.fabricColor || '화이트'} / ${order.fabricGsm}GSM / ${order.fabricWidth}mm / ${order.fabricQty}롤`;
      btn.innerHTML = `
        <span>${specSummary}</span>
        <span class="spec-date">${order.date}</span>
      `;

      btn.addEventListener('click', () => {
        const lineVal = order.productionLine || 'SB2라인';
        const lineSelect = document.getElementById('order-production-line');
        if (lineSelect) {
          lineSelect.value = lineVal;
        }
        const widthInput = document.getElementById('fabric-width');
        if (widthInput) {
          widthInput.setAttribute('max', lineVal === 'SB1라인' ? '3500' : '2800');
        }

        const productCodeInput = document.getElementById('order-product-code');
        if (productCodeInput) {
          productCodeInput.value = order.productCode || (order.productName ? order.productName.split(' ')[0] : '부직포');
        }

        document.getElementById('fabric-color').value = order.fabricColor || '화이트';
        document.getElementById('fabric-gsm').value = order.fabricGsm || 60;
        document.getElementById('fabric-width').value = order.fabricWidth || 1600;
        document.getElementById('fabric-length').value = order.fabricLength || 1000;
        document.getElementById('fabric-weight').value = order.fabricWeight || 45;
        document.getElementById('fabric-qty').value = order.fabricQty || 10;
        document.getElementById('order-total-weight').value = order.totalWeight || (order.fabricQty * order.fabricWeight) || 0;
        document.getElementById('order-memo').value = order.memo || '';

        const normalOpt = document.getElementById('proc-normal');
        const uvOpt = document.getElementById('proc-uv');
        const hydroOpt = document.getElementById('proc-hydro');
        const flameOpt = document.getElementById('proc-flame');
        const optionChecks = [normalOpt, uvOpt, hydroOpt, flameOpt];

        // Reset default
        normalOpt.checked = true;
        uvOpt.checked = false;
        hydroOpt.checked = false;
        flameOpt.checked = false;

        // Parse option codes (e.g. WHITE-24 -> code "24")
        const prodName = order.productName || '';
        const match = prodName.match(/\S+ [A-Z]+-(\d+)_/);
        if (match && match[1]) {
          const codes = match[1];
          if (codes !== '1') {
            normalOpt.checked = false;
            if (codes.includes('2')) uvOpt.checked = true;
            if (codes.includes('3')) hydroOpt.checked = true;
            if (codes.includes('4')) flameOpt.checked = true;
          }
        }

        // Apply styles
        optionChecks.forEach(c => {
          if (c.checked) c.parentElement.classList.add('checked');
          else c.parentElement.classList.remove('checked');
        });

        updateFabricNamePreview();
        showToast('이전 주문 사양을 불러왔습니다.', 'success');
      });

      container.appendChild(btn);
    });
  }

  // Cancel adding order
  document.getElementById('btn-cancel-add-order').addEventListener('click', goBackFromOrderForm);

  // Real-time fabric spec live listeners to build name & recalculate weights
  const fabricFields = ['order-product-code', 'fabric-color', 'fabric-gsm', 'fabric-width', 'fabric-length', 'fabric-weight', 'fabric-qty'];
  fabricFields.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', updateFabricNamePreview);
      el.addEventListener('change', updateFabricNamePreview);
    }
  });

  // Processing options checkbox listeners
  const normalOpt = document.getElementById('proc-normal');
  const uvOpt = document.getElementById('proc-uv');
  const hydroOpt = document.getElementById('proc-hydro');
  const flameOpt = document.getElementById('proc-flame');
  const optionChecks = [normalOpt, uvOpt, hydroOpt, flameOpt];

  optionChecks.forEach(chk => {
    chk.addEventListener('change', (e) => {
      const target = e.target;
      if (target === normalOpt && normalOpt.checked) {
        uvOpt.checked = false;
        hydroOpt.checked = false;
        flameOpt.checked = false;
      } else if (uvOpt.checked || hydroOpt.checked || flameOpt.checked) {
        normalOpt.checked = false;
      } else {
        normalOpt.checked = true;
      }
      
      // Update styling class
      optionChecks.forEach(c => {
        if (c.checked) {
          c.parentElement.classList.add('checked');
        } else {
          c.parentElement.classList.remove('checked');
        }
      });
      
      updateFabricNamePreview();
    });
  });

  // Order form submit handler
  document.getElementById('form-add-order').addEventListener('submit', (e) => {
    e.preventDefault();

    const client = state.clients.find(c => c.id === state.selectedClientId);
    if (!client && !state.editingOrderId) return;

    const productionLine = document.getElementById('order-production-line').value;
    const color = document.getElementById('fabric-color').value;
    const gsm = parseInt(document.getElementById('fabric-gsm').value);
    const width = parseInt(document.getElementById('fabric-width').value);
    const length = parseInt(document.getElementById('fabric-length').value);
    const weight = parseFloat(document.getElementById('fabric-weight').value);
    const qty = parseInt(document.getElementById('fabric-qty').value);

    // Dynamic width validation based on production line
    if (productionLine === 'SB1라인' && width > 3500) {
      showToast('SB1라인의 최대 생산 가능 폭은 3500mm (3.5M)입니다.', 'danger');
      return;
    }
    if (productionLine === 'SB2라인' && width > 2800) {
      showToast('SB2라인의 최대 생산 가능 폭은 2800mm (2.8M)입니다.', 'danger');
      return;
    }

    // Get new fields
    const totalWeight = parseFloat(document.getElementById('order-total-weight').value) || 0;
    const dueDate = document.getElementById('order-due-date').value;
    const memo = document.getElementById('order-memo').value;

    // Retrieve generated name exactly from live preview box
    const generatedName = document.getElementById('fabric-name-preview').textContent;

    if (state.editingOrderId) {
      const order = state.orders.find(o => o.id === state.editingOrderId);
      if (!order) return;

      const productCode = document.getElementById('order-product-code').value.trim() || '부직포';
      const updatedOrder = {
        ...order,
        productCode: productCode,
        productionLine: productionLine,
        fabricColor: color,
        fabricGsm: gsm,
        fabricWidth: width,
        fabricLength: length,
        fabricWeight: weight,
        fabricQty: qty,
        totalWeight: totalWeight,
        dueDate: dueDate,
        memo: memo,
        productName: generatedName
      };

      db.collection('orders').doc(state.editingOrderId).set(updatedOrder)
        .then(() => {
          showToast('오더 정보가 성공적으로 수정되었습니다.', 'success');
          
          state.editingOrderId = null;
          document.getElementById('add-order-title').textContent = "새 부직포 오더 등록";
          document.getElementById('btn-save-order').textContent = "오더 등록";
          
          resetOrderFormToDefaults();
          
          if (state.selectedOrderId) {
            openOrderDetail(state.selectedOrderId);
          } else if (state.activeTab === 'panel-client-orders') {
            openClientOrders(state.selectedClientId);
          } else if (state.selectedClientId) {
            openClientDetails(state.selectedClientId);
          } else {
            showPanel(state.activeTab);
          }
        })
        .catch(err => {
          console.error("Error updating order:", err);
          showToast('오더 정보 수정에 실패했습니다.', 'danger');
        });
    } else {
      const newOrderId = `ORD-${Math.floor(Math.random() * 9000) + 1000}`;

      // Calculate next queueOrder for this production line
      const pendingOrdersForLine = state.orders.filter(o => o.status === 'pending' && (o.productionLine || 'SB2라인') === productionLine);
      let nextQueueOrder = 0;
      if (pendingOrdersForLine.length > 0) {
        const currentMax = Math.max(...pendingOrdersForLine.map(o => o.queueOrder !== undefined ? o.queueOrder : -1));
        nextQueueOrder = currentMax + 1;
      }

      const productCode = document.getElementById('order-product-code').value.trim() || '부직포';
      const newOrder = {
        id: newOrderId,
        clientId: client.id,
        clientName: client.name || client.clientName || '거래처',
        productCode: productCode,
        productionLine: productionLine,
        fabricColor: color,
        fabricGsm: gsm,
        fabricWidth: width,
        fabricLength: length,
        fabricWeight: weight,
        fabricQty: qty,
        totalWeight: totalWeight,
        dueDate: dueDate,
        memo: memo,
        productName: generatedName,
        date: new Date().toLocaleDateString('ko-KR'),
        status: 'pending',
        queueOrder: nextQueueOrder,
        createdBy: state.currentUser ? state.currentUser.name : '시스템'
      };

      state.orders.push(newOrder);
      saveOrders();

      resetOrderFormToDefaults();

      // Refresh UI
      renderClientMarkers();
      if (state.activeTab === 'panel-client-orders') {
        openClientOrders(client.id);
      } else {
        openClientDetails(client.id);
      }
      showToast('새 오더 건이 접수되어 생산 대기열에 진입했습니다.', 'success');
    }
  });

  // Status category filter events
  document.querySelectorAll('#status-filter-chips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#status-filter-chips .chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      renderOrders(chip.dataset.filter);
    });
  });

  // Production Line category filter events
  document.querySelectorAll('#line-filter-chips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#line-filter-chips .chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      state.orderLineFilter = chip.dataset.lineFilter;
      renderOrders();
    });
  });

  // Report Production Line filter events
  document.querySelectorAll('#report-line-filter-chips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#report-line-filter-chips .chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      state.reportLineFilter = chip.dataset.reportLine;
      renderReportModalContent();
    });
  });

  // Schedule Production Line filter events
  document.querySelectorAll('#schedule-line-filter-chips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#schedule-line-filter-chips .chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      state.scheduleLineFilter = chip.dataset.scheduleLine;
      state.selectedScheduleId = 'current'; // Reset to current schedule on line filter switch
      loadPastSchedules().then(() => {
        renderProductionSchedule();
      });
    });
  });

  // Delivery start and complete datetime-local manual input change listeners
  const handleDeliveryDateChange = () => {
    const orderId = state.selectedOrderId;
    if (!orderId) return;
    const idx = state.orders.findIndex(o => o.id === orderId);
    if (idx === -1) return;

    const order = state.orders[idx];
    const startVal = document.getElementById('detail-order-delivery-start').value;
    const endVal = document.getElementById('detail-order-delivery-end').value;

    const startObj = parseDatetimeLocalValue(startVal);
    const endObj = parseDatetimeLocalValue(endVal);

    const prevStatus = order.status;

    order.deliveryStart = startObj ? startObj.toISOString() : null;
    order.deliveryComplete = endObj ? endObj.toISOString() : null;

    if (order.deliveryStart) {
      if (!order.deliveryStartedBy) {
        const operatorName = state.currentUser ? state.currentUser.name : 'Unknown Operator';
        order.deliveryStartedBy = operatorName;
      }
    } else {
      order.deliveryStartedBy = null;
    }

    const deliveryOperatorSpan = document.getElementById('detail-order-delivery-start-operator');
    if (deliveryOperatorSpan) {
      deliveryOperatorSpan.textContent = order.deliveryStart && order.deliveryStartedBy 
        ? `(등록자: ${order.deliveryStartedBy})` 
        : '';
    }

    // Auto-sync status based on dates
    syncOrderStatusFromDates(order);

    // Cascading updates for logical time flow
    if (order.deliveryComplete && !order.deliveryStart) {
      order.deliveryStart = order.deliveryComplete;
      const startInput = document.getElementById('detail-order-delivery-start');
      if (startInput) startInput.value = endVal;
    }
    
    // Ensure production milestones are filled if delivery has started
    if (order.deliveryStart) {
      if (!order.productionStart) {
        order.productionStart = order.deliveryStart;
        const startTimeEl = document.getElementById('detail-order-start-time');
        if (startTimeEl) startTimeEl.textContent = formatToFriendlyDate(order.productionStart);
      }
      if (!order.productionComplete) {
        order.productionComplete = order.deliveryStart;
        const endTimeEl = document.getElementById('detail-order-end-time');
        if (endTimeEl) endTimeEl.textContent = formatToFriendlyDate(order.productionComplete);
      }
    }

    saveOrders();

    // Refresh UI lists
    renderClientMarkers();
    if (state.activeTab === 'panel-orders') {
      renderOrders();
    } else {
      renderClients();
      if (state.selectedClientId) {
        renderClientSpecificOrders(state.selectedClientId);
      }
    }

    // Inform user of any state changes
    if (prevStatus !== order.status) {
      showToast(`오더 상태가 '${getStatusKorean(order.status)}'(으)로 변경되었습니다.`, 'success');
    } else {
      showToast('배송 일시가 업데이트되었습니다.', 'success');
    }

    // Refresh details panel
    openOrderDetail(orderId);
  };

  const startInputEl = document.getElementById('detail-order-delivery-start');
  const endInputEl = document.getElementById('detail-order-delivery-end');
  if (startInputEl) startInputEl.addEventListener('change', handleDeliveryDateChange);
  if (endInputEl) endInputEl.addEventListener('change', handleDeliveryDateChange);

  // Open report modal trigger
  const openReportBtn = document.getElementById('btn-open-report');
  if (openReportBtn) {
    openReportBtn.addEventListener('click', openReportModal);
  }

  // Open schedule modal trigger
  const openScheduleBtn = document.getElementById('btn-open-schedule');
  if (openScheduleBtn) {
    openScheduleBtn.addEventListener('click', openScheduleModal);
  }

  // Close report modal triggers
  const closeReportBtn = document.getElementById('btn-close-report');
  if (closeReportBtn) closeReportBtn.addEventListener('click', closeReportModal);
  
  const modalCloseBtn = document.getElementById('modal-btn-close');
  if (modalCloseBtn) modalCloseBtn.addEventListener('click', closeReportModal);

  const reportModal = document.getElementById('report-modal');
  if (reportModal) {
    reportModal.addEventListener('click', (e) => {
      if (e.target === reportModal) {
        closeReportModal();
      }
    });
  }

  // Close schedule modal triggers
  const closeScheduleBtn = document.getElementById('btn-close-schedule');
  if (closeScheduleBtn) closeScheduleBtn.addEventListener('click', closeScheduleModal);

  const modalScheduleCloseBtn = document.getElementById('modal-schedule-btn-close');
  if (modalScheduleCloseBtn) modalScheduleCloseBtn.addEventListener('click', closeScheduleModal);

  const scheduleModal = document.getElementById('schedule-modal');
  if (scheduleModal) {
    scheduleModal.addEventListener('click', (e) => {
      if (e.target === scheduleModal) {
        closeScheduleModal();
      }
    });
  }

  const orderDetailModal = document.getElementById('order-detail-modal');
  if (orderDetailModal) {
    orderDetailModal.addEventListener('click', (e) => {
      if (e.target === orderDetailModal) {
        closeOrderDetailModal();
      }
    });
  }

  // Schedule Lock and Save button
  const saveScheduleBtn = document.getElementById('btn-save-schedule');
  if (saveScheduleBtn) {
    saveScheduleBtn.addEventListener('click', saveCurrentSchedule);
  }

  // Select past schedule dropdown listener
  const selectPastSchedule = document.getElementById('select-past-schedule');
  if (selectPastSchedule) {
    selectPastSchedule.addEventListener('change', (e) => {
      state.selectedScheduleId = e.target.value;
      renderProductionSchedule();
    });
  }

  // Production Report Refresh button
  const refreshProductionReportBtn = document.getElementById('btn-refresh-production-report');
  if (refreshProductionReportBtn) {
    refreshProductionReportBtn.addEventListener('click', renderReportModalContent);
  }

  // Modal actions (Excel & Print)
  const modalExcelBtn = document.getElementById('modal-btn-export-excel');
  if (modalExcelBtn) {
    modalExcelBtn.addEventListener('click', exportOrdersToExcel);
  }

  const modalPrintBtn = document.getElementById('modal-btn-print');
  if (modalPrintBtn) {
    modalPrintBtn.addEventListener('click', () => {
      window.print();
    });
  }

  // ----------------------------------------------------
  // Delivery Report & Completed Report Modal Event Listeners
  // ----------------------------------------------------
  // 1. Delivery Pending Report Event Listeners
  const openDeliveryReportBtn = document.getElementById('btn-open-delivery-report');
  if (openDeliveryReportBtn) {
    openDeliveryReportBtn.addEventListener('click', openDeliveryReportModal);
  }

  const closeDeliveryReportBtn = document.getElementById('btn-close-delivery-report');
  if (closeDeliveryReportBtn) {
    closeDeliveryReportBtn.addEventListener('click', closeDeliveryReportModal);
  }

  const modalDeliveryCloseBtn = document.getElementById('modal-delivery-btn-close');
  if (modalDeliveryCloseBtn) {
    modalDeliveryCloseBtn.addEventListener('click', closeDeliveryReportModal);
  }

  const deliveryReportModal = document.getElementById('delivery-report-modal');
  if (deliveryReportModal) {
    deliveryReportModal.addEventListener('click', (e) => {
      if (e.target === deliveryReportModal) {
        closeDeliveryReportModal();
      }
    });
  }

  const refreshDeliveryReportBtn = document.getElementById('btn-refresh-delivery-report');
  if (refreshDeliveryReportBtn) {
    refreshDeliveryReportBtn.addEventListener('click', renderDeliveryReportModalContent);
  }

  const modalDeliveryExcelBtn = document.getElementById('modal-delivery-btn-export-excel');
  if (modalDeliveryExcelBtn) {
    modalDeliveryExcelBtn.addEventListener('click', exportDeliveryOrdersToExcel);
  }

  const modalDeliveryPrintBtn = document.getElementById('modal-delivery-btn-print');
  if (modalDeliveryPrintBtn) {
    modalDeliveryPrintBtn.addEventListener('click', () => {
      window.print();
    });
  }

  const modalDeliveryStatementBtn = document.getElementById('modal-delivery-btn-statement');
  if (modalDeliveryStatementBtn) {
    modalDeliveryStatementBtn.addEventListener('click', openDeliveryStatementModal);
  }

  // Delivery Statement Modal Event Listeners
  const closeStatementBtn1 = document.getElementById('btn-close-delivery-statement');
  if (closeStatementBtn1) {
    closeStatementBtn1.addEventListener('click', closeDeliveryStatementModal);
  }
  
  const closeStatementBtn2 = document.getElementById('btn-close-delivery-statement-footer');
  if (closeStatementBtn2) {
    closeStatementBtn2.addEventListener('click', closeDeliveryStatementModal);
  }
  

  const downloadStatementPdfBtn = document.getElementById('btn-download-delivery-statement-pdf');
  if (downloadStatementPdfBtn) {
    downloadStatementPdfBtn.addEventListener('click', downloadDeliveryStatementPdf);
  }


  const deliveryStatementModal = document.getElementById('delivery-statement-modal');
  if (deliveryStatementModal) {
    deliveryStatementModal.addEventListener('click', (e) => {
      if (e.target === deliveryStatementModal) {
        closeDeliveryStatementModal();
      }
    });
  }

  // Handle print media state classes and dynamic styles
  window.addEventListener('beforeprint', () => {
    const statementModal = document.getElementById('delivery-statement-modal');
    if (statementModal && statementModal.classList.contains('active')) {
      document.body.classList.add('printing-statement');
    }
    
    const labelModal = document.getElementById('order-label-modal');
    if (labelModal && labelModal.classList.contains('active')) {
      document.body.classList.add('printing-label');
      
      // Dynamic print style insertion for orientation
      if (activeLabelOrder) {
        const isAgricultural = activeLabelOrder.productName.includes('농업용') || 
                               (activeLabelOrder.productCode && activeLabelOrder.productCode.includes('농업용'));
        let printStyleEl = document.getElementById('label-print-orientation-style');
        if (!printStyleEl) {
          printStyleEl = document.createElement('style');
          printStyleEl.id = 'label-print-orientation-style';
          document.head.appendChild(printStyleEl);
        }
        if (isAgricultural) {
          printStyleEl.innerHTML = `@page { size: 132mm 103mm landscape; margin: 0; }`;
        } else {
          printStyleEl.innerHTML = `@page { size: 103mm 132mm portrait; margin: 0; }`;
        }
      }
    }
  });

  window.addEventListener('afterprint', () => {
    document.body.classList.remove('printing-statement');
    document.body.classList.remove('printing-label');
    const printStyleEl = document.getElementById('label-print-orientation-style');
    if (printStyleEl) {
      printStyleEl.innerHTML = '';
    }
  });

  const addManualItemBtn = document.getElementById('btn-add-manual-item');
  if (addManualItemBtn) {
    addManualItemBtn.addEventListener('click', addManualItemToStatement);
  }

  const pagesContainer = document.getElementById('delivery-statement-pages-container');
  if (pagesContainer) {
    pagesContainer.addEventListener('input', handleStatementContainerInput);
  }

  // 2. Delivery Completed Report Event Listeners
  const openDeliveryCompletedReportBtn = document.getElementById('btn-open-delivery-completed-report');
  if (openDeliveryCompletedReportBtn) {
    openDeliveryCompletedReportBtn.addEventListener('click', openDeliveryCompletedReportModal);
  }

  const closeDeliveryCompletedReportBtn = document.getElementById('btn-close-delivery-completed-report');
  if (closeDeliveryCompletedReportBtn) {
    closeDeliveryCompletedReportBtn.addEventListener('click', closeDeliveryCompletedReportModal);
  }

  const modalDeliveryCompletedCloseBtn = document.getElementById('modal-delivery-completed-btn-close');
  if (modalDeliveryCompletedCloseBtn) {
    modalDeliveryCompletedCloseBtn.addEventListener('click', closeDeliveryCompletedReportModal);
  }

  const deliveryCompletedReportModal = document.getElementById('delivery-completed-report-modal');
  if (deliveryCompletedReportModal) {
    deliveryCompletedReportModal.addEventListener('click', (e) => {
      if (e.target === deliveryCompletedReportModal) {
        closeDeliveryCompletedReportModal();
      }
    });
  }

  const refreshDeliveryCompletedReportBtn = document.getElementById('btn-refresh-delivery-completed-report');
  if (refreshDeliveryCompletedReportBtn) {
    refreshDeliveryCompletedReportBtn.addEventListener('click', renderDeliveryCompletedReportModalContent);
  }

  const filterDeliveryCompletedDatesBtn = document.getElementById('btn-filter-delivery-completed-dates');
  if (filterDeliveryCompletedDatesBtn) {
    filterDeliveryCompletedDatesBtn.addEventListener('click', renderDeliveryCompletedReportModalContent);
  }

  const modalDeliveryCompletedExcelBtn = document.getElementById('modal-delivery-completed-btn-export-excel');
  if (modalDeliveryCompletedExcelBtn) {
    modalDeliveryCompletedExcelBtn.addEventListener('click', exportDeliveryCompletedOrdersToExcel);
  }

  const modalDeliveryCompletedPrintBtn = document.getElementById('modal-delivery-completed-btn-print');
  if (modalDeliveryCompletedPrintBtn) {
    modalDeliveryCompletedPrintBtn.addEventListener('click', () => {
      window.print();
    });
  }

  const modalSchedulePrintBtn = document.getElementById('modal-schedule-btn-print');
  if (modalSchedulePrintBtn) {
    modalSchedulePrintBtn.addEventListener('click', downloadScheduleAsPdf);
  }

  // ----------------------------------------------------
  // User Authentication UI Toggles & Handlers
  // ----------------------------------------------------
  const loginForm = document.getElementById('form-login');
  const registerForm = document.getElementById('form-register');
  const authSubtitle = document.getElementById('auth-subtitle');
  
  const linkToRegister = document.getElementById('link-go-to-register');
  const linkToLogin = document.getElementById('link-go-to-login');

  if (linkToRegister) {
    linkToRegister.addEventListener('click', (e) => {
      e.preventDefault();
      loginForm.classList.remove('active');
      loginForm.style.display = 'none';
      registerForm.classList.add('active');
      registerForm.style.display = 'flex';
      authSubtitle.textContent = 'MES 시스템 신규 관리자 등록';
    });
  }

  if (linkToLogin) {
    linkToLogin.addEventListener('click', (e) => {
      e.preventDefault();
      registerForm.classList.remove('active');
      registerForm.style.display = 'none';
      loginForm.classList.add('active');
      loginForm.style.display = 'flex';
      authSubtitle.textContent = '생산 및 물류 통합 관리 시스템';
    });
  }

  // Handle Login submission
  if (loginForm) {
    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;

      showToast('로그인 정보를 확인하는 중입니다...', 'info');

      const networkTimeout = setTimeout(() => {
        showToast('네트워크 연결이 지연되고 있습니다. 인터넷 혹은 Firebase 방화벽 설정을 확인해 주세요.', 'danger');
      }, 8000);

      firebase.auth().signInWithEmailAndPassword(email, password)
        .then(() => {
          clearTimeout(networkTimeout);
          showToast('로그인에 성공했습니다.', 'success');
        })
        .catch(err => {
          clearTimeout(networkTimeout);
          console.error('로그인 실패:', err);
          let errorMsg = '로그인에 실패했습니다. 이메일과 비밀번호를 확인하세요.';
          if (err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential') {
            errorMsg = '이메일 주소 또는 비밀번호가 틀립니다.';
          } else if (err.code === 'auth/invalid-email') {
            errorMsg = '유효하지 않은 이메일 형식입니다.';
          } else {
            errorMsg = '오류: ' + err.message;
          }
          showToast(errorMsg, 'danger');
        });
    });
  }

  // Handle Register submission
  if (registerForm) {
    registerForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('register-name').value.trim();
      const email = document.getElementById('register-email').value.trim();
      const password = document.getElementById('register-password').value;
      const confirmPassword = document.getElementById('register-password-confirm').value;

      if (password.length < 6) {
        showToast('비밀번호는 최소 6자리 이상이어야 합니다.', 'danger');
        return;
      }

      if (password !== confirmPassword) {
        showToast('비밀번호 확인이 일치하지 않습니다.', 'danger');
        return;
      }

      showToast('회원가입 요청을 전송하고 있습니다...', 'info');

      const networkTimeout = setTimeout(() => {
        showToast('네트워크 연결이 지연되고 있습니다. Firebase 방화벽 설정을 확인해 주세요.', 'danger');
      }, 8000);

      firebase.auth().createUserWithEmailAndPassword(email, password)
        .then((userCredential) => {
          const user = userCredential.user;
          return user.updateProfile({ displayName: name }).then(() => {
            const isSuperAdmin = (email === 'znenter83@gmail.com');
            const userData = {
              uid: user.uid,
              email: email,
              name: name,
              approved: isSuperAdmin,
              role: isSuperAdmin ? 'admin' : 'user',
              requestedAt: new Date().toISOString()
            };
            return db.collection('users').doc(user.uid).set(userData);
          });
        })
        .then(() => {
          clearTimeout(networkTimeout);
          const isSuperAdmin = (email === 'znenter83@gmail.com');
          if (isSuperAdmin) {
            showToast('최고 관리자로 가입 및 자동 로그인되었습니다.', 'success');
          } else {
            showToast('가입 신청이 완료되었습니다. 관리자 승인 대기 단계입니다.', 'info');
          }
        })
        .catch(err => {
          clearTimeout(networkTimeout);
          console.error('회원가입 실패:', err);
          let errorMsg = '회원가입에 실패했습니다. 입력값을 확인하세요.';
          if (err.code === 'auth/email-already-in-use') {
            errorMsg = '이미 가입된 이메일 주소입니다.';
          } else if (err.code === 'auth/invalid-email') {
            errorMsg = '유효하지 않은 이메일 형식입니다.';
          } else if (err.code === 'auth/weak-password') {
            errorMsg = '비밀번호 강도가 너무 약합니다 (6자 이상 필요).';
          } else {
            errorMsg = '오류: ' + err.message;
          }
          showToast(errorMsg, 'danger');
        });
    });
  }

  // Handle Logout button click
  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      if (confirm('로그아웃 하시겠습니까?')) {
        firebase.auth().signOut()
          .then(() => {
            showToast('로그아웃되었습니다.', 'info');
          })
          .catch(err => {
            console.error(err);
            showToast('로그아웃에 실패했습니다.', 'danger');
          });
      }
    });
  }

  // Handle Toggle Dashboard click (for mobile collapse/expand)
  const toggleDashboardBtn = document.getElementById('btn-toggle-dashboard');
  if (toggleDashboardBtn) {
    toggleDashboardBtn.addEventListener('click', () => {
      const dashboard = document.getElementById('dashboard');
      if (!dashboard) return;
      const isCollapsed = dashboard.classList.toggle('collapsed');
      
      const icon = document.getElementById('toggle-dashboard-icon');
      if (icon) {
        icon.setAttribute('data-lucide', isCollapsed ? 'chevron-up' : 'chevron-down');
        lucide.createIcons();
      }
      
      showToast(isCollapsed ? '대시보드가 접혔습니다. 지도를 넓게 볼 수 있습니다.' : '대시보드가 열렸습니다.', 'info');
    });
  }

  // Mobile Top handle tap-to-toggle
  const dashboard = document.getElementById('dashboard');
  if (dashboard) {
    dashboard.addEventListener('click', (e) => {
      if (window.innerWidth > 768) return;
      
      // Calculate click location relative to dashboard top
      const rect = dashboard.getBoundingClientRect();
      const relativeY = e.clientY - rect.top;
      
      // If clicked in the top 24px padding area (where the grab handle is), toggle collapse
      if (relativeY >= 0 && relativeY <= 24) {
        e.stopPropagation();
        if (toggleDashboardBtn) toggleDashboardBtn.click();
      }
    });
  }

  // Handle Pending Screen Logout button click
  const pendingLogoutBtn = document.getElementById('btn-pending-logout');
  if (pendingLogoutBtn) {
    pendingLogoutBtn.addEventListener('click', () => {
      firebase.auth().signOut()
        .then(() => {
          showToast('로그아웃되었습니다.', 'info');
          
          const loginForm = document.getElementById('form-login');
          const registerForm = document.getElementById('form-register');
          const pendingScreen = document.getElementById('auth-pending');
          const authSubtitle = document.getElementById('auth-subtitle');
          
          if (pendingScreen) pendingScreen.style.display = 'none';
          if (registerForm) registerForm.style.display = 'none';
          if (loginForm) {
            loginForm.style.display = 'flex';
            loginForm.classList.add('active');
          }
          if (authSubtitle) authSubtitle.textContent = '생산 및 물류 통합 관리 시스템';
        })
        .catch(err => {
          console.error(err);
          showToast('로그아웃에 실패했습니다.', 'danger');
        });
    });
  }

  // ----------------------------------------------------
  // Color Manager Event Listeners
  // ----------------------------------------------------
  const colorModal = document.getElementById('color-manager-modal');
  const openColorBtn = document.getElementById('btn-open-color-manager');
  const closeColorBtn = document.getElementById('btn-close-color-manager');
  const addColorForm = document.getElementById('form-add-color');
  
  if (openColorBtn && colorModal) {
    openColorBtn.addEventListener('click', () => {
      colorModal.classList.add('active');
      renderColorManagerList();
    });
  }
  
  if (closeColorBtn && colorModal) {
    closeColorBtn.addEventListener('click', () => {
      colorModal.classList.remove('active');
    });
  }
  
  if (colorModal) {
    colorModal.addEventListener('click', (e) => {
      if (e.target === colorModal) {
        colorModal.classList.remove('active');
      }
    });
  }
  
  if (addColorForm) {
    addColorForm.addEventListener('submit', (e) => {
      e.preventDefault();
      
      const name = document.getElementById('new-color-name').value.trim();
      const code = document.getElementById('new-color-code').value.trim().toUpperCase();
      const hex = document.getElementById('new-color-hex').value;
      
      if (!name || !code) {
        showToast("색상명과 영문코드를 입력해 주세요.", "danger");
        return;
      }
      
      // Check if duplicate name or code exists
      const isDuplicate = state.colors.some(c => c.name === name || c.code === code);
      if (isDuplicate) {
        showToast("이미 존재하는 색상명 또는 색상코드입니다.", "danger");
        return;
      }
      
      const newId = `col-${Date.now()}`;
      const newColor = {
        id: newId,
        name: name,
        code: code,
        hex: hex,
        isDefault: false
      };
      
      db.collection('colors').doc(newId).set(newColor)
        .then(() => {
          showToast(`새 컬러 '${name}'가 정상 추가되었습니다.`, 'success');
          addColorForm.reset();
          document.getElementById('new-color-hex').value = '#f97316'; // Reset color picker default
        })
        .catch(err => {
          console.error("Error adding color:", err);
          showToast("새 컬러 등록에 실패했습니다.", "danger");
        });
    });
  }

  // ----------------------------------------------------
  // Database Backup & Restore Event Listeners
  // ----------------------------------------------------
  const dbBackupDownloadBtn = document.getElementById('btn-db-backup-download');
  if (dbBackupDownloadBtn) {
    dbBackupDownloadBtn.addEventListener('click', exportDatabase);
  }

  const triggerFileSelectBtn = document.getElementById('btn-trigger-file-select');
  const dbRestoreFileInput = document.getElementById('input-db-restore-file');
  const selectedRestoreFilename = document.getElementById('selected-restore-filename');
  const dbRestoreUploadBtn = document.getElementById('btn-db-restore-upload');

  if (triggerFileSelectBtn && dbRestoreFileInput) {
    triggerFileSelectBtn.addEventListener('click', () => {
      dbRestoreFileInput.click();
    });
  }

  if (dbRestoreFileInput) {
    dbRestoreFileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        if (selectedRestoreFilename) {
          selectedRestoreFilename.textContent = file.name;
        }
        if (dbRestoreUploadBtn) {
          dbRestoreUploadBtn.removeAttribute('disabled');
        }
      } else {
        if (selectedRestoreFilename) {
          selectedRestoreFilename.textContent = 'JSON 백업 파일 선택...';
        }
        if (dbRestoreUploadBtn) {
          dbRestoreUploadBtn.setAttribute('disabled', 'true');
        }
      }
    });
  }

  if (dbRestoreUploadBtn) {
    dbRestoreUploadBtn.addEventListener('click', () => {
      importDatabase();
    });
  }
}

// Translations state helpers
function getStatusKorean(status) {
  switch (status) {
    case 'pending': return '대기';
    case 'production': return '생산중';
    case 'shipping_pending': return '배송대기';
    case 'shipped': return '배송대기';
    case 'completed': return '완료';
    default: return status;
  }
}

// Toast alerts notifications
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  let iconName = 'info';
  if (type === 'success') iconName = 'check-circle';
  if (type === 'danger') iconName = 'alert-triangle';

  toast.innerHTML = `
    <i data-lucide="${iconName}"></i>
    <span>${message}</span>
  `;

  container.appendChild(toast);
  lucide.createIcons();

  setTimeout(() => {
    toast.style.animation = 'slideInRight 0.3s reverse forwards';
    toast.addEventListener('animationend', () => {
      toast.remove();
    });
  }, 3500);
}

// Date parsing and formatting helper functions
function parseDateStringToDate(dateStr) {
  if (!dateStr) return null;
  let d = new Date(dateStr);
  if (!isNaN(d.getTime())) {
    return d;
  }

  // Handle "YYYY. M. D. 오전/오후 H:M:S" format
  const koRegex = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(오전|오후)\s*(\d{1,2}):(\d{2}):(\d{2})/;
  const match = dateStr.match(koRegex);
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1;
    const day = parseInt(match[3], 10);
    const isPm = match[4] === '오후';
    let hour = parseInt(match[5], 10);
    const min = parseInt(match[6], 10);
    const sec = parseInt(match[7], 10);

    if (isPm && hour !== 12) {
      hour += 12;
    } else if (!isPm && hour === 12) {
      hour = 0;
    }
    
    return new Date(year, month, day, hour, min, sec);
  }
  
  // Handle "YYYY. M. D. 오전/오후 H:M" format
  const koRegexNoSec = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(오전|오후)\s*(\d{1,2}):(\d{2})/;
  const matchNoSec = dateStr.match(koRegexNoSec);
  if (matchNoSec) {
    const year = parseInt(matchNoSec[1], 10);
    const month = parseInt(matchNoSec[2], 10) - 1;
    const day = parseInt(matchNoSec[3], 10);
    const isPm = matchNoSec[4] === '오후';
    let hour = parseInt(matchNoSec[5], 10);
    const min = parseInt(matchNoSec[6], 10);

    if (isPm && hour !== 12) {
      hour += 12;
    } else if (!isPm && hour === 12) {
      hour = 0;
    }
    
    return new Date(year, month, day, hour, min, 0);
  }

  return null;
}

function formatToDatetimeLocal(date) {
  if (!date) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

function formatToFriendlyDate(dateStr) {
  if (!dateStr) return '-';
  const dateObj = parseDateStringToDate(dateStr);
  if (!dateObj) return dateStr;
  return dateObj.toLocaleString('ko-KR');
}

function parseDatetimeLocalValue(val) {
  if (!val) return null;
  const parts = val.split('T');
  if (parts.length !== 2) return null;
  const dateParts = parts[0].split('-');
  const timeParts = parts[1].split(':');
  if (dateParts.length !== 3 || timeParts.length < 2) return null;
  
  const year = parseInt(dateParts[0], 10);
  const month = parseInt(dateParts[1], 10) - 1;
  const day = parseInt(dateParts[2], 10);
  const hour = parseInt(timeParts[0], 10);
  const minute = parseInt(timeParts[1], 10);
  
  return new Date(year, month, day, hour, minute, 0);
}

function syncOrderStatusFromDates(order) {
  if (order.deliveryComplete) {
    order.status = 'completed';
  } else if (order.deliveryStart) {
    order.status = 'shipped';
  } else if (order.productionStart) {
    order.status = 'production';
  } else {
    order.status = 'pending';
  }
}

// Export pending and production orders to Excel (CSV with UTF-8 BOM)
function exportOrdersToExcel() {
  // Filter for pending and production orders
  const targetOrders = state.orders.filter(o => o.status === 'pending' || o.status === 'production');

  if (targetOrders.length === 0) {
    showToast('엑셀로 출력할 대기 또는 생산중인 오더가 없습니다.', 'info');
    return;
  }

  // Helper to escape CSV values safely
  const escapeCsv = (val) => {
    if (val === undefined || val === null) return '';
    let str = String(val);
    // Replace all double quotes with double-double quotes for CSV escaping
    str = str.replace(/"/g, '""');
    // If it contains comma, double-quote, or newline, wrap it in double quotes
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str}"`;
    }
    return str;
  };

  // Build Excel layout
  const todayStr = new Date().toLocaleString('ko-KR');
  
  // Custom styled meta rows
  const titleRow = `"[생 산 지 시 서]"`;
  const metaRow1 = `출력일시,${escapeCsv(todayStr)}`;
  const metaRow2 = `작성부서,(주)동호산업 생산물류팀`;
  const metaRow3 = `대상 오더,미완료 오더 (대기 및 생산중 총 ${targetOrders.length}건)`;
  const emptyRow = ``;

  // CSV Table Headers
  const tableHeaders = [
    '오더번호',
    '거래처명',
    '제품명',
    '컬러',
    '평량(GSM)',
    '폭(mm)',
    '길이(m)',
    '중량(kg/롤)',
    '주문수량(롤)',
    '총중량(kg)',
    '접수일자',
    '납기일자',
    '상태',
    '생산시작일시',
    '요청사항'
  ];

  let totalQty = 0;
  let totalWt = 0;

  const dataRows = targetOrders.map(order => {
    const qty = parseInt(order.fabricQty, 10) || 0;
    const wt = parseFloat(order.totalWeight) || (qty * (parseFloat(order.fabricWeight) || 0));
    totalQty += qty;
    totalWt += wt;

    return [
      order.id,
      order.clientName,
      order.productName,
      order.fabricColor,
      order.fabricGsm,
      order.fabricWidth,
      order.fabricLength,
      order.fabricWeight,
      qty,
      wt,
      order.date,
      order.dueDate || '미지정',
      getStatusKorean(order.status),
      formatToFriendlyDate(order.productionStart),
      order.memo || ''
    ];
  });

  // Summary Row at the bottom
  const summaryRow = [
    '합계',
    '-',
    '-',
    '-',
    '-',
    '-',
    '-',
    '-',
    totalQty,
    totalWt,
    '-',
    '-',
    '-',
    '-',
    '총 생산 예정 수량 요약'
  ];

  // Assemble CSV lines
  const csvLines = [
    titleRow,
    metaRow1,
    metaRow2,
    metaRow3,
    emptyRow,
    tableHeaders.map(escapeCsv).join(','),
    ...dataRows.map(row => row.map(escapeCsv).join(',')),
    emptyRow,
    summaryRow.map(escapeCsv).join(',')
  ];

  const csvContent = csvLines.join('\r\n');

  // Excel UTF-8 BOM to resolve Korean character corruption
  const bom = '\uFEFF';
  const blob = new Blob([bom + csvContent], { type: 'text/csv;charset=utf-8;' });
  
  // Download file in browser
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  
  const fileDateStr = new Date().toISOString().split('T')[0];
  link.setAttribute('href', url);
  link.setAttribute('download', `(주)동호산업_생산지시서_${fileDateStr}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  
  showToast(`${targetOrders.length}건의 오더가 포함된 생산지시서가 엑셀로 출력되었습니다.`, 'success');
}

// Open and render the Report Modal
function openReportModal() {
  const modal = document.getElementById('report-modal');
  if (!modal) return;

  // Reset report line filter to 'all'
  state.reportLineFilter = 'all';

  // Sync active chip classes in report line filter
  const reportLineChips = document.querySelectorAll('#report-line-filter-chips .chip');
  reportLineChips.forEach(chip => {
    if (chip.dataset.reportLine === 'all') {
      chip.classList.add('active');
    } else {
      chip.classList.remove('active');
    }
  });

  renderReportModalContent();

  // Open Modal
  modal.classList.add('active');

  // Start 10-minute auto refresh interval
  if (state.productionReportInterval) clearInterval(state.productionReportInterval);
  state.productionReportInterval = setInterval(() => {
    renderReportModalContent();
  }, 600000); // 10 minutes
}

// Render content inside Report Modal based on state.reportLineFilter
function renderReportModalContent() {
  const lineFilter = state.reportLineFilter || 'all';
  let targetOrders = state.orders.filter(o => o.status === 'pending' || o.status === 'production');

  // Apply Line Filter
  if (lineFilter !== 'all') {
    targetOrders = targetOrders.filter(o => (o.productionLine || 'SB2라인') === lineFilter);
  }

  // Sort: production first, then pending by queueOrder
  targetOrders.sort((a, b) => {
    if (a.status === 'production' && b.status !== 'production') return -1;
    if (a.status !== 'production' && b.status === 'production') return 1;
    if (a.status === 'production') {
      const startA = a.productionStart ? new Date(a.productionStart) : new Date(0);
      const startB = b.productionStart ? new Date(b.productionStart) : new Date(0);
      if (startA - startB !== 0) return startA - startB;
      return new Date(a.date) - new Date(b.date) || a.id.localeCompare(b.id);
    }
    if (a.status === 'pending') {
      const qA = a.queueOrder !== undefined ? a.queueOrder : 999999;
      const qB = b.queueOrder !== undefined ? b.queueOrder : 999999;
      if (qA !== qB) return qA - qB;
      return new Date(a.date) - new Date(b.date) || a.id.localeCompare(b.id);
    }
    return 0;
  });

  // 1. KPI Summaries
  const pendingCount = targetOrders.filter(o => o.status === 'pending').length;
  const productionCount = targetOrders.filter(o => o.status === 'production').length;
  const totalCount = targetOrders.length;

  document.getElementById('report-kpi-count').textContent = `${totalCount}건`;
  document.getElementById('report-kpi-count-split').textContent = `대기 ${pendingCount} | 생산중 ${productionCount}`;

  let totalRolls = 0;
  let totalWeight = 0;

  targetOrders.forEach(o => {
    totalRolls += parseInt(o.fabricQty, 10) || 0;
    totalWeight += parseFloat(o.totalWeight) || ((parseInt(o.fabricQty, 10) || 0) * (parseFloat(o.fabricWeight) || 0));
  });

  document.getElementById('report-kpi-rolls').textContent = `${totalRolls.toLocaleString()} 롤`;
  document.getElementById('report-kpi-weight').textContent = `${totalWeight.toLocaleString()} kg`;
  document.getElementById('report-kpi-weight-tons').textContent = `${(totalWeight / 1000).toFixed(2)} 톤 (Tons)`;

  // 2. Color distribution calculation
  const colorBarsContainer = document.getElementById('report-color-bars');
  if (colorBarsContainer) {
    const colorCounts = {};
    targetOrders.forEach(o => {
      const col = o.fabricColor || '기타';
      colorCounts[col] = (colorCounts[col] || 0) + (parseInt(o.fabricQty, 10) || 0);
    });

    colorBarsContainer.innerHTML = '';

    const colorsList = Object.keys(colorCounts).sort((a, b) => colorCounts[b] - colorCounts[a]);
    
    // Dynamically build color presets for bar representation from state.colors
    const colorHexes = {};
    if (state.colors) {
      state.colors.forEach(c => {
        colorHexes[c.name] = c.hex;
      });
    }

    if (colorsList.length === 0) {
      colorBarsContainer.innerHTML = '<div style="font-size:0.75rem; color:var(--text-muted); text-align:center;">생산 대기중인 원단 색상이 없습니다.</div>';
    } else {
      colorsList.forEach(col => {
        const rolls = colorCounts[col];
        const pct = totalRolls > 0 ? (rolls / totalRolls * 100).toFixed(1) : 0;
        const barColor = colorHexes[col] || 'var(--accent-cyan)';
        const isDarkColor = col === '블랙';

        const row = document.createElement('div');
        row.className = 'color-progress-row';
        row.innerHTML = `
          <span class="color-name-label">${col}</span>
          <div class="color-bar-wrapper">
            <div class="color-bar-fill" style="width: ${pct}%; background-color: ${barColor}; border: ${isDarkColor ? '1px solid rgba(255,255,255,0.15)' : 'none'};"></div>
          </div>
          <span class="color-val-label">${rolls} 롤 (${pct}%)</span>
        `;
        colorBarsContainer.appendChild(row);
      });
    }
  }

  // 3. Render Detailed Table
  const tableBody = document.getElementById('report-table-body');
  tableBody.innerHTML = '';

  if (targetOrders.length === 0) {
    tableBody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 40px; color: var(--text-muted);">미완료(대기/생산중) 오더 목록이 비어있습니다.</td></tr>';
  } else {
    targetOrders.forEach(order => {
      const orderWt = parseFloat(order.totalWeight) || (order.fabricQty * order.fabricWeight);
      const memo = order.memo ? order.memo : '-';
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="font-weight: 700; color: var(--accent-cyan); font-family: monospace;">${order.id} <span style="font-size: 0.65rem; color: var(--text-muted); font-weight: normal; margin-left: 4px;">(${order.productionLine || 'SB2라인'})</span></td>
        <td style="font-weight: 600;">${order.clientName}</td>
        <td><span class="product-name-link" onclick="openOrderDetailAndCloseProductionReport('${order.id}')">${order.productName}</span></td>
        <td style="font-size: 0.76rem; color: var(--text-secondary); white-space: normal; word-break: break-all; max-width: 200px; line-height: 1.3;">${memo}</td>
        <td class="txt-right" style="font-weight: 600;">${order.fabricQty} 롤</td>
        <td class="txt-right" style="font-weight: 600; color: #a78bfa;">${orderWt.toLocaleString()} kg</td>
        <td>${order.dueDate || '미지정'}</td>
        <td><span class="status-badge ${order.status}" style="font-size: 0.65rem; padding: 2px 6px;">${getStatusKorean(order.status)}</span></td>
      `;
      tableBody.appendChild(tr);
    });
  }

  // 4. Update Generated Timestamp
  document.getElementById('report-generated-date').textContent = `출력 일시: ${new Date().toLocaleString('ko-KR')}`;

  lucide.createIcons();
}

// Close production report modal and clear timer
function closeReportModal() {
  const modal = document.getElementById('report-modal');
  if (modal) {
    modal.classList.remove('active');
  }
  if (state.productionReportInterval) {
    clearInterval(state.productionReportInterval);
    state.productionReportInterval = null;
  }
}

// Open and render the Production Schedule Modal
function openScheduleModal() {
  const modal = document.getElementById('schedule-modal');
  if (!modal) return;

  state.scheduleLineFilter = 'SB2라인'; // Default line filter inside scheduler modal
  state.selectedScheduleId = 'current'; // Reset to current schedule on open

  // Sync active chip classes in schedule line filter
  const scheduleLineChips = document.querySelectorAll('#schedule-line-filter-chips .chip');
  scheduleLineChips.forEach(chip => {
    if (chip.dataset.scheduleLine === 'SB2라인') {
      chip.classList.add('active');
    } else {
      chip.classList.remove('active');
    }
  });

  state.scheduleModalOpen = true;

  // Load past schedules, then render
  loadPastSchedules().then(() => {
    renderProductionSchedule();
  });

  // Open Modal
  modal.classList.add('active');
}

// Close production schedule modal
function closeScheduleModal() {
  const modal = document.getElementById('schedule-modal');
  if (modal) {
    modal.classList.remove('active');
  }
  state.scheduleModalOpen = false;
}

// Close order detail modal
function closeOrderDetailModal() {
  const modal = document.getElementById('order-detail-modal');
  if (modal) {
    modal.classList.remove('active');
  }
  state.selectedOrderId = null;
}

// Open order detail and close schedule modal
function openOrderDetailAndCloseSchedule(orderId) {
  closeScheduleModal();
  openOrderDetail(orderId);
}

// Open order detail and close production report modal
function openOrderDetailAndCloseProductionReport(orderId) {
  closeReportModal();
  openOrderDetail(orderId);
}

// Open order detail and close delivery report modal
function openOrderDetailAndCloseDeliveryReport(orderId) {
  closeDeliveryReportModal();
  openOrderDetail(orderId);
}

// Firebase Firestore Real-time Synchronization
function initFirestoreSync() {
  // If we are already subscribed, do not duplicate subscriptions
  if (state.unsubscribeClients) state.unsubscribeClients();
  if (state.unsubscribeOrders) state.unsubscribeOrders();

  // Start colors sync
  initColorsSync();

  // 1. Sync Clients collection
  state.unsubscribeClients = db.collection('clients').onSnapshot(snapshot => {
    state.clients = [];
    snapshot.forEach(doc => {
      state.clients.push(doc.data());
    });
    
    // Seed default mock clients if completely empty on first load
    if (state.clients.length === 0) {
      const defaultClients = [
        { id: 'cli-1', name: '대영 부직포텍스', owner: '이대영', phone: '043-877-1920', lat: 37.0150, lng: 127.5650, memo: '충북 음성군 금왕읍 / 오전 배송 선호' },
        { id: 'cli-2', name: '영도 실업', owner: '조영도', phone: '043-652-2931', lat: 36.9920, lng: 127.5450, memo: '충북 음성군 생극면 / 하차용 지게차 대기 필수' }
      ];
      defaultClients.forEach(c => {
        db.collection('clients').doc(c.id).set(c);
      });
      return;
    }

    renderClientMarkers();
    if (state.activeTab === 'panel-clients') {
      renderClients();
    }
  }, err => {
    console.error("Clients sync error:", err);
  });

  // 2. Sync Orders collection
  state.unsubscribeOrders = db.collection('orders').onSnapshot(snapshot => {
    state.orders = [];
    snapshot.forEach(doc => {
      state.orders.push(doc.data());
    });

    // Seed default mock orders if completely empty on first load
    if (state.orders.length === 0 && state.clients.length > 0) {
      const defaultOrders = [
        {
          id: 'ORD-1049',
          clientId: 'cli-1',
          clientName: '대영 부직포텍스',
          fabricColor: '화이트',
          fabricGsm: 60,
          fabricWidth: 1600,
          fabricLength: 1000,
          fabricWeight: 45,
          fabricQty: 12,
          productName: '부직포 화이트_60GSM_1600mm x 1000m (45kg)',
          date: new Date().toLocaleDateString('ko-KR'),
          status: 'pending'
        },
        {
          id: 'ORD-2891',
          clientId: 'cli-2',
          clientName: '영도 실업',
          fabricColor: '블랙',
          fabricGsm: 80,
          fabricWidth: 1000,
          fabricLength: 500,
          fabricWeight: 20,
          fabricQty: 30,
          productName: '부직포 블랙_80GSM_1000mm x 500m (20kg)',
          date: new Date().toLocaleDateString('ko-KR'),
          status: 'production'
        }
      ];
      defaultOrders.forEach(o => {
        db.collection('orders').doc(o.id).set(o);
      });
      return;
    }

    renderClientMarkers();
    if (state.activeTab === 'panel-orders') {
      renderOrders();
    }
    if (state.scheduleModalOpen) {
      renderProductionSchedule();
    }
    // Auto-update details views if open
    if (state.selectedOrderId) {
      const currentOrder = state.orders.find(o => o.id === state.selectedOrderId);
      if (currentOrder) {
        openOrderDetail(state.selectedOrderId);
      }
    }
    if (state.selectedClientId) {
      renderClientSpecificOrders(state.selectedClientId);
    }
  }, err => {
    console.error("Orders sync error:", err);
  });
}

// Authentication Check and Listener initialization
function initAuthCheck() {
  firebase.auth().onAuthStateChanged(user => {
    const portal = document.getElementById('auth-portal');
    const nameEl = document.getElementById('user-display-name');
    const loginForm = document.getElementById('form-login');
    const registerForm = document.getElementById('form-register');
    const pendingScreen = document.getElementById('auth-pending');
    
    // Unsubscribe from any previous user snapshot listener to avoid duplicates/leaks
    if (state.unsubscribeUserDoc) {
      state.unsubscribeUserDoc();
      state.unsubscribeUserDoc = null;
    }
    
    if (user) {
      console.log('인증 상태 감지: 로그인 완료 (이메일:', user.email, ', UID:', user.uid, ')');

      // Subscribe to real-time updates for user profile
      const userRef = db.collection('users').doc(user.uid);
      
      state.unsubscribeUserDoc = userRef.onSnapshot(doc => {
        let userData;
        const isSuperAdmin = (user.email === 'znenter83@gmail.com');
        
        if (!doc.exists) {
          console.log('사용자 정보 문서가 없습니다. 자동 생성합니다...');
          userData = {
            uid: user.uid,
            email: user.email,
            name: user.displayName || (isSuperAdmin ? '최고 관리자' : '일반 사용자'),
            approved: isSuperAdmin, // true for znenter83@gmail.com, false for others
            role: isSuperAdmin ? 'admin' : 'user',
            requestedAt: new Date().toISOString()
          };
          userRef.set(userData).then(() => {
            console.log('사용자 문서 초기 생성 성공');
          }).catch(err => {
            console.error('사용자 문서 생성 실패:', err);
          });
          return; // Wait for the next snapshot trigger once document is created
        }
        
        userData = doc.data();
        console.log('사용자 정보 로드 완료 (이름:', userData.name, ', 승인여부:', userData.approved, ', 역할:', userData.role, ')');
        
        // Safety: Make sure znenter83@gmail.com is ALWAYS admin and approved in Firestore
        if (isSuperAdmin && (!userData.approved || userData.role !== 'admin')) {
          userData.approved = true;
          userData.role = 'admin';
          userRef.update({ approved: true, role: 'admin' });
        }
        
        // Perform actions based on approval status
        if (userData.approved) {
          state.currentUser = userData; // Save user details in state
          console.log('승인된 사용자입니다. 대시보드를 활성화합니다.');
          if (portal) portal.classList.add('hide');
          if (nameEl) nameEl.textContent = userData.name || user.displayName || user.email;
          if (pendingScreen) pendingScreen.style.display = 'none';
          
          // If admin, show user approval tab, backup tab and start user sync
          const approvalsTab = document.getElementById('tab-approvals');
          const dbBackupTab = document.getElementById('tab-db-backup');
          if (userData.role === 'admin') {
            if (approvalsTab) approvalsTab.style.display = 'flex';
            if (dbBackupTab) dbBackupTab.style.display = 'flex';
            initUserApprovalsSync();
          } else {
            if (approvalsTab) approvalsTab.style.display = 'none';
            if (dbBackupTab) dbBackupTab.style.display = 'none';
            if (state.unsubscribeUsers) {
              state.unsubscribeUsers();
              state.unsubscribeUsers = null;
            }
          }
          
          // Start normal real-time client/order sync
          initFirestoreSync();
        } else {
          console.log('미승인 사용자입니다. 승인 대기 화면을 활성화합니다.');
          if (portal) portal.classList.remove('hide');
          if (loginForm) loginForm.style.display = 'none';
          if (registerForm) registerForm.style.display = 'none';
          if (pendingScreen) {
            pendingScreen.style.display = 'flex';
            pendingScreen.classList.add('active');
          }
          
          const authSubtitle = document.getElementById('auth-subtitle');
          if (authSubtitle) authSubtitle.textContent = '관리자 가입 승인 대기';
          if (nameEl) nameEl.textContent = '-';
          
          // Detach database sync listeners
          cleanupDatabaseSync();
        }
      }, err => {
        console.error("Firestore DB 사용자 조회 실패:", err);
        // Do not alert, show offline friendly toast
        showToast("사용자 권한 상태를 확인하는 중 네트워크 오류가 발생했습니다. (오프라인/대기)", "danger");
      });
      
    } else {
      // User is signed out: Reset state and show login
      if (portal) portal.classList.remove('hide');
      if (pendingScreen) pendingScreen.style.display = 'none';
      if (registerForm) registerForm.style.display = 'none';
      if (loginForm) {
        loginForm.style.display = 'flex';
        loginForm.classList.add('active');
      }
      
      const authSubtitle = document.getElementById('auth-subtitle');
      if (authSubtitle) authSubtitle.textContent = '생산 및 물류 통합 관리 시스템';
      if (nameEl) nameEl.textContent = '-';
      
      const approvalsTab = document.getElementById('tab-approvals');
      if (approvalsTab) approvalsTab.style.display = 'none';
      const dbBackupTab = document.getElementById('tab-db-backup');
      if (dbBackupTab) dbBackupTab.style.display = 'none';
      
      cleanupDatabaseSync();
      
      // Clear data locally
      state.clients = [];
      state.orders = [];
      state.usersList = [];
      state.currentUser = null; // Clear user details in state
      state.orderStatusFilter = 'all';
      state.orderLineFilter = 'all';
      state.reportLineFilter = 'all';

      // Reset active chips on UI
      document.querySelectorAll('#status-filter-chips .chip').forEach(c => {
        if (c.dataset.filter === 'all') c.classList.add('active');
        else c.classList.remove('active');
      });
      document.querySelectorAll('#line-filter-chips .chip').forEach(c => {
        if (c.dataset.lineFilter === 'all') c.classList.add('active');
        else c.classList.remove('active');
      });

      renderClientMarkers();
      
      if (state.activeTab === 'panel-clients') {
        renderClients();
      } else if (state.activeTab === 'panel-orders') {
        renderOrders();
      }
      
      // Reset active tab to default panel
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      const tabClients = document.getElementById('tab-clients');
      if (tabClients) tabClients.classList.add('active');
      state.activeTab = 'panel-clients';
      showPanel('panel-clients');
    }
  });
}

// Detach all real-time listeners and clear state subscriptions
function cleanupDatabaseSync() {
  if (state.unsubscribeClients) {
    state.unsubscribeClients();
    state.unsubscribeClients = null;
  }
  if (state.unsubscribeOrders) {
    state.unsubscribeOrders();
    state.unsubscribeOrders = null;
  }
  if (state.unsubscribeUsers) {
    state.unsubscribeUsers();
    state.unsubscribeUsers = null;
  }
  if (state.unsubscribeUserDoc) {
    state.unsubscribeUserDoc();
    state.unsubscribeUserDoc = null;
  }
  if (state.unsubscribeColors) {
    state.unsubscribeColors();
    state.unsubscribeColors = null;
  }
}

// User Approvals real-time database listener (Admin only)
function initUserApprovalsSync() {
  if (state.unsubscribeUsers) return; // Prevent double listeners
  
  console.log("initUserApprovalsSync: 가입 대기자 목록 실시간 동기화 시작...");
  state.unsubscribeUsers = db.collection('users')
    .onSnapshot(snapshot => {
      console.log("initUserApprovalsSync: 사용자 스냅샷 수신 완료. 문서 수:", snapshot.size);
      state.usersList = [];
      snapshot.forEach(doc => {
        const data = doc.data();
        console.log("initUserApprovalsSync: 가입 사용자 정보 -> 이메일:", data.email, "승인여부:", data.approved, "역할:", data.role);
        state.usersList.push(data);
      });
      
      // Sort in-memory (descending by requestedAt)
      state.usersList.sort((a, b) => {
        const dateA = a.requestedAt ? new Date(a.requestedAt) : new Date(0);
        const dateB = b.requestedAt ? new Date(b.requestedAt) : new Date(0);
        return dateB - dateA;
      });
      
      if (state.activeTab === 'panel-approvals') {
        renderUserApprovals();
      }
    }, err => {
      console.error("User approvals sync error:", err);
      showToast("가입 대기자 목록을 불러오지 못했습니다: " + err.message, "danger");
    });
}

// Render User Approvals in the dashboard side panel
function renderUserApprovals() {
  const container = document.getElementById('approval-list-container');
  const emptyMessage = document.getElementById('approval-empty');
  if (!container) return;
  
  // Clear any existing list items
  container.querySelectorAll('.user-card').forEach(el => el.remove());
  
  // Check if there are any users other than the super admin
  const listToRender = (state.usersList || []).filter(u => u.email !== 'znenter83@gmail.com');
  
  if (listToRender.length === 0) {
    if (emptyMessage) emptyMessage.style.display = 'flex';
    return;
  }
  
  if (emptyMessage) emptyMessage.style.display = 'none';
  
  listToRender.forEach(user => {
    const card = document.createElement('div');
    card.className = 'user-card';
    
    card.innerHTML = `
      <div class="user-meta">
        <span class="user-name">
          <i data-lucide="user" style="width: 14px; height: 14px; color: var(--accent-cyan);"></i>
          ${user.name || '이름 없음'}
        </span>
        <span class="user-email">${user.email}</span>
      </div>
      <div class="user-actions">
        ${!user.approved 
          ? `<button class="btn-approve-user" data-uid="${user.uid}">승인</button>` 
          : `<button class="btn-revoke-user" data-uid="${user.uid}">회수</button>`
        }
        <button class="btn-reject-user" data-uid="${user.uid}">삭제</button>
      </div>
    `;
    
    // Bind click events for actions
    const approveBtn = card.querySelector('.btn-approve-user');
    if (approveBtn) {
      approveBtn.addEventListener('click', () => {
        db.collection('users').doc(user.uid).update({ approved: true })
          .then(() => showToast(`${user.name || user.email}님이 최종 승인되었습니다.`, 'success'))
          .catch(err => console.error(err));
      });
    }
    
    const revokeBtn = card.querySelector('.btn-revoke-user');
    if (revokeBtn) {
      revokeBtn.addEventListener('click', () => {
        if (confirm(`${user.name || user.email}님의 대시보드 접근 권한을 즉시 회수하시겠습니까?`)) {
          db.collection('users').doc(user.uid).update({ approved: false })
            .then(() => showToast(`${user.name || user.email}님의 권한이 취소되었습니다.`, 'info'))
            .catch(err => console.error(err));
        }
      });
    }
    
    const rejectBtn = card.querySelector('.btn-reject-user');
    if (rejectBtn) {
      rejectBtn.addEventListener('click', () => {
        if (confirm(`정말 이 가입자 정보를 데이터베이스에서 완전히 삭제하시겠습니까?`)) {
          db.collection('users').doc(user.uid).delete()
            .then(() => showToast('가입 신청 정보가 완전히 소멸되었습니다.', 'danger'))
            .catch(err => console.error(err));
        }
      });
    }
    
    container.appendChild(card);
  });
  
  lucide.createIcons();
}

// Real-time synchronization of fabric colors
function initColorsSync() {
  if (state.unsubscribeColors) return; // Prevent duplicate listeners
  
  state.unsubscribeColors = db.collection('colors')
    .onSnapshot(snapshot => {
      state.colors = [];
      snapshot.forEach(doc => {
        state.colors.push(doc.data());
      });
      
      // Seed default colors if empty
      if (state.colors.length === 0) {
        const defaultColors = [
          { id: 'col-white', name: '화이트', code: 'WHITE', hex: '#ffffff', isDefault: true },
          { id: 'col-black', name: '블랙', code: 'BLACK', hex: '#1e293b', isDefault: true },
          { id: 'col-blue', name: '블루', code: 'BLUE', hex: '#3b82f6', isDefault: true },
          { id: 'col-green', name: '그린', code: 'GREEN', hex: '#10b981', isDefault: true },
          { id: 'col-gray', name: '그레이', code: 'GRAY', hex: '#6b7280', isDefault: true },
          { id: 'col-pink', name: '핑크', code: 'PINK', hex: '#ec4899', isDefault: true },
          { id: 'col-yellow', name: '옐로우', code: 'YELLOW', hex: '#eab308', isDefault: true }
        ];
        
        defaultColors.forEach(c => {
          db.collection('colors').doc(c.id).set(c)
            .catch(err => console.error("Error seeding color:", err));
        });
        return;
      }
      
      // Populate select dropdown in form
      renderColorDropdown();
      
      // Populate list in color manager modal
      renderColorManagerList();
    }, err => {
      console.error("Colors sync error:", err);
      showToast("원단 컬러 정보를 가져오지 못했습니다.", "danger");
    });
}

// Populate the color dropdown in the add order form
function renderColorDropdown() {
  const select = document.getElementById('fabric-color');
  if (!select) return;
  
  // Keep track of the currently selected color value to restore it
  const currentValue = select.value;
  
  select.innerHTML = '';
  
  state.colors.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = `${c.name} (${c.code})`;
    select.appendChild(opt);
  });
  
  // Restore previous selection if still valid, otherwise default to first option
  if (currentValue && state.colors.some(c => c.name === currentValue)) {
    select.value = currentValue;
  } else if (select.options.length > 0) {
    select.value = select.options[0].value;
  }
  
  // Update name preview
  updateFabricNamePreview();
}

// Render colors inside the Color Manager Modal list
function renderColorManagerList() {
  const container = document.getElementById('color-manager-list');
  if (!container) return;
  
  container.innerHTML = '';
  
  state.colors.forEach(c => {
    const item = document.createElement('div');
    item.className = `color-manager-item ${c.isDefault ? 'is-default' : ''}`;
    
    // Set custom glow background colors
    item.style.setProperty('--item-glow', `${c.hex}30`);
    
    item.innerHTML = `
      <div class="color-meta-info">
        <div class="color-preview-circle" style="background-color: ${c.hex};"></div>
        <span class="color-title-txt">${c.name}</span>
        <span class="color-code-txt">${c.code}</span>
      </div>
      <button type="button" class="btn-delete-color" data-id="${c.id}" title="삭제">
        <i data-lucide="trash-2"></i>
      </button>
    `;
    
    // Bind delete click event
    const delBtn = item.querySelector('.btn-delete-color');
    if (delBtn && !c.isDefault) {
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm(`컬러 '${c.name} (${c.code})'를 영구 삭제하시겠습니까?`)) {
          db.collection('colors').doc(c.id).delete()
            .then(() => showToast(`컬러 '${c.name}'가 정상 삭제되었습니다.`, 'success'))
            .catch(err => {
              console.error("Error deleting color:", err);
              showToast("컬러 삭제에 실패했습니다.", "danger");
            });
        }
      });
    }
    
    container.appendChild(item);
  });
  
  lucide.createIcons();
}

// ============================================================================
// NEW FUNCTIONALITIES: EDITING, PENDING DELIVERY FLOW & DELIVERY REPORT
// ============================================================================

// Open Client Edit Form
function openEditClientForm(clientId) {
  state.editingClientId = clientId;
  const client = state.clients.find(c => c.id === clientId);
  if (!client) return;

  document.getElementById('client-name').value = client.name || client.clientName || '';
  document.getElementById('client-owner').value = client.owner || '';
  document.getElementById('client-phone').value = client.phone || '';
  document.getElementById('client-lat').value = client.lat;
  document.getElementById('client-lng').value = client.lng;
  document.getElementById('client-memo').value = client.memo || '';

  document.getElementById('add-client-title').textContent = "거래처 정보 수정";
  document.getElementById('btn-save-client').textContent = "거래처 수정 완료";

  showPanel('panel-add-client');
}

// Open Order Edit Form
function openEditOrderForm(orderId) {
  state.editingOrderId = orderId;
  const order = state.orders.find(o => o.id === orderId);
  if (!order) return;

  const lineSelect = document.getElementById('order-production-line');
  if (lineSelect) {
    lineSelect.value = order.productionLine || 'SB2라인';
    const widthInput = document.getElementById('fabric-width');
    if (widthInput) {
      widthInput.setAttribute('max', (order.productionLine || 'SB2라인') === 'SB1라인' ? '3500' : '2800');
    }
  }

  const productCodeInput = document.getElementById('order-product-code');
  if (productCodeInput) {
    productCodeInput.value = order.productCode || (order.productName ? order.productName.split(' ')[0] : '부직포');
  }

  document.getElementById('fabric-color').value = order.fabricColor || '화이트';
  document.getElementById('fabric-gsm').value = order.fabricGsm || 60;
  document.getElementById('fabric-width').value = order.fabricWidth || 1600;
  document.getElementById('fabric-length').value = order.fabricLength || 1000;
  document.getElementById('fabric-weight').value = order.fabricWeight || 45;
  document.getElementById('fabric-qty').value = order.fabricQty || 10;
  document.getElementById('order-total-weight').value = order.totalWeight || (order.fabricQty * order.fabricWeight) || 0;
  document.getElementById('order-due-date').value = order.dueDate || '';
  document.getElementById('order-memo').value = order.memo || '';

  const normalOpt = document.getElementById('proc-normal');
  const uvOpt = document.getElementById('proc-uv');
  const hydroOpt = document.getElementById('proc-hydro');
  const flameOpt = document.getElementById('proc-flame');
  const optionChecks = [normalOpt, uvOpt, hydroOpt, flameOpt];

  // Reset default
  normalOpt.checked = true;
  uvOpt.checked = false;
  hydroOpt.checked = false;
  flameOpt.checked = false;

  // Parse option codes (e.g. WHITE-24 -> code "24")
  const prodName = order.productName || '';
  const match = prodName.match(/\S+ [A-Z]+-(\d+)_/);
  if (match && match[1]) {
    const codes = match[1];
    if (codes !== '1') {
      normalOpt.checked = false;
      if (codes.includes('2')) uvOpt.checked = true;
      if (codes.includes('3')) hydroOpt.checked = true;
      if (codes.includes('4')) flameOpt.checked = true;
    }
  }

  // Apply styles
  optionChecks.forEach(c => {
    if (c.checked) c.parentElement.classList.add('checked');
    else c.parentElement.classList.remove('checked');
  });

  document.getElementById('add-order-title').textContent = "부직포 오더 수정";
  document.getElementById('order-target-client-name').textContent = order.clientName || '거래처';
  document.getElementById('btn-save-order').textContent = "오더 수정 완료";

  const detailModal = document.getElementById('order-detail-modal');
  if (detailModal) detailModal.classList.remove('active');

  updateFabricNamePreview();
  showPanel('panel-add-order');
}

// Reset order registration form to default values
function resetOrderFormToDefaults() {
  document.getElementById('form-add-order').reset();
  const productCodeInput = document.getElementById('order-product-code');
  if (productCodeInput) {
    productCodeInput.value = '부직포';
  }
  document.getElementById('order-production-line').value = 'SB2라인';
  document.getElementById('fabric-color').value = '화이트';
  document.getElementById('fabric-gsm').value = '60';
  document.getElementById('fabric-width').value = '1600';
  document.getElementById('fabric-width').setAttribute('max', '2800');
  document.getElementById('fabric-length').value = '1000';
  document.getElementById('fabric-weight').value = '45';
  document.getElementById('fabric-qty').value = '10';
  document.getElementById('order-memo').value = '';

  // Reset default due date
  const today = new Date();
  today.setDate(today.getDate() + 7);
  document.getElementById('order-due-date').value = today.toISOString().substring(0, 10);

  // Reset processing options styling & default selection
  const normalOpt = document.getElementById('proc-normal');
  const uvOpt = document.getElementById('proc-uv');
  const hydroOpt = document.getElementById('proc-hydro');
  const flameOpt = document.getElementById('proc-flame');
  const optionChecks = [normalOpt, uvOpt, hydroOpt, flameOpt];
  
  normalOpt.checked = true;
  uvOpt.checked = false;
  hydroOpt.checked = false;
  flameOpt.checked = false;
  optionChecks.forEach(c => {
    if (c.checked) c.parentElement.classList.add('checked');
    else c.parentElement.classList.remove('checked');
  });
}

// Open and render the Delivery Report Modal
// Open and render the Delivery Report Modal
function openDeliveryReportModal() {
  const modal = document.getElementById('delivery-report-modal');
  if (!modal) return;

  renderDeliveryReportModalContent();

  // Open Modal
  modal.classList.add('active');

  // Start 10-minute auto refresh interval
  if (state.deliveryReportInterval) clearInterval(state.deliveryReportInterval);
  state.deliveryReportInterval = setInterval(() => {
    renderDeliveryReportModalContent();
  }, 600000); // 10 minutes
}

// Close the Delivery Report Modal
function closeDeliveryReportModal() {
  const modal = document.getElementById('delivery-report-modal');
  if (modal) modal.classList.remove('active');
  if (state.deliveryReportInterval) {
    clearInterval(state.deliveryReportInterval);
    state.deliveryReportInterval = null;
  }
}

// Render content inside Delivery Report Modal
function renderDeliveryReportModalContent() {
  // Filter orders: shipping_pending OR shipped
  let targetOrders = state.orders.filter(o => o.status === 'shipping_pending' || o.status === 'shipped');

  // Sort orders: shipping_pending first, then shipped
  targetOrders.sort((a, b) => {
    if (a.status === 'shipping_pending' && b.status !== 'shipping_pending') return -1;
    if (a.status !== 'shipping_pending' && b.status === 'shipping_pending') return 1;
    
    if (a.status === 'shipping_pending') {
      const dateA = a.productionComplete ? new Date(a.productionComplete) : new Date(0);
      const dateB = b.productionComplete ? new Date(b.productionComplete) : new Date(0);
      return dateA - dateB; // Oldest productionComplete first
    } else {
      const dateA = a.deliveryStart ? new Date(a.deliveryStart) : new Date(0);
      const dateB = b.deliveryStart ? new Date(b.deliveryStart) : new Date(0);
      return dateA - dateB; // Oldest deliveryStart first
    }
  });

  // Calculate KPIs
  const pendingOrders = targetOrders.filter(o => o.status === 'shipping_pending');
  const activeOrders = targetOrders.filter(o => o.status === 'shipped');
  
  const pendingCount = pendingOrders.length;
  let pendingRolls = 0;
  pendingOrders.forEach(o => pendingRolls += (parseInt(o.fabricQty, 10) || 0));

  const activeCount = activeOrders.length;
  let activeRolls = 0;
  activeOrders.forEach(o => activeRolls += (parseInt(o.fabricQty, 10) || 0));

  document.getElementById('delivery-kpi-pending-count').textContent = `${pendingCount}건`;
  document.getElementById('delivery-kpi-pending-rolls').textContent = `총 ${pendingRolls.toLocaleString()} 롤`;

  document.getElementById('delivery-kpi-active-count').textContent = `${activeCount}건`;
  document.getElementById('delivery-kpi-active-rolls').textContent = `총 ${activeRolls.toLocaleString()} 롤`;

  // Render Table Rows
  const tableBody = document.getElementById('delivery-report-table-body');
  tableBody.innerHTML = '';

  if (targetOrders.length === 0) {
    tableBody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding: 40px; color: var(--text-muted);">배송대기 중인 오더가 없습니다.</td></tr>';
  } else {
    targetOrders.forEach(order => {
      const driverInfo = order.deliveryCar 
        ? `${order.deliveryCar} / ${order.deliveryDriver} (${order.deliveryPhone})` 
        : '<span style="color: var(--text-muted); font-size: 0.72rem;">등록 대기</span>';

      const dateCol = order.status === 'shipping_pending'
        ? `<span style="color: var(--accent-orange); font-size: 0.72rem;">배송대기 (생산완료: ${formatToFriendlyDate(order.productionComplete)})</span>`
        : formatToFriendlyDate(order.deliveryStart);

      const memo = order.memo ? order.memo : '-';
      const qty = parseInt(order.fabricQty, 10) || 0;
      const totalWt = parseFloat(order.totalWeight) || (qty * (parseFloat(order.fabricWeight) || 0));

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="text-align: center;"><input type="checkbox" class="chk-delivery-item" data-order-id="${order.id}" data-client-id="${order.clientId}"></td>
        <td style="font-weight: 700; color: var(--accent-cyan); font-family: monospace;">${order.id}</td>
        <td style="font-weight: 600;">${order.clientName}</td>
        <td><span class="product-name-link" onclick="openOrderDetailAndCloseDeliveryReport('${order.id}')">${order.productName}</span></td>
        <td style="text-align: right; font-weight: 600;">${qty}</td>
        <td style="text-align: right; font-weight: 600;">${totalWt.toFixed(1)}</td>
        <td style="font-size: 0.76rem; color: var(--text-secondary); white-space: normal; word-break: break-all; max-width: 200px; line-height: 1.3;">${memo}</td>
        <td>${driverInfo}</td>
        <td>${dateCol}</td>
      `;
      tableBody.appendChild(tr);
    });
  }

  // Reset select-all checkbox
  const chkAll = document.getElementById('chk-delivery-all');
  if (chkAll) {
    chkAll.checked = false;
  }
  
  // Disable the print statement button by default
  const btnStatement = document.getElementById('modal-delivery-btn-statement');
  if (btnStatement) {
    btnStatement.disabled = true;
  }

  // Bind change listeners to checkboxes
  document.querySelectorAll('.chk-delivery-item').forEach(checkbox => {
    checkbox.addEventListener('change', handleDeliveryCheckboxChange);
  });

  if (chkAll) {
    chkAll.removeEventListener('change', handleDeliverySelectAllChange);
    chkAll.addEventListener('change', handleDeliverySelectAllChange);
  }

  document.getElementById('delivery-report-generated-date').textContent = `출력 일시: ${new Date().toLocaleString('ko-KR')}`;
  lucide.createIcons();
}

// Export delivery report orders to Excel (CSV with UTF-8 BOM)
function exportDeliveryOrdersToExcel() {
  const targetOrders = state.orders.filter(o => o.status === 'shipping_pending' || o.status === 'shipped');

  if (targetOrders.length === 0) {
    showToast('엑셀로 출력할 배송대기 중인 오더가 없습니다.', 'info');
    return;
  }

  const escapeCsv = (val) => {
    if (val === undefined || val === null) return '';
    let str = String(val);
    str = str.replace(/"/g, '""');
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str}"`;
    }
    return str;
  };

  const todayStr = new Date().toLocaleString('ko-KR');
  const titleRow = `"[배 송 대 기 리 포 트]"`;
  const metaRow1 = `출력일시,${escapeCsv(todayStr)}`;
  const metaRow2 = `작성부서,(주)동호산업 생산물류팀`;
  const emptyRow = ``;

  const tableHeaders = [
    '오더번호',
    '거래처명',
    '제품명',
    '수량(롤)',
    '총중량(kg)',
    '차량번호',
    '기사성명',
    '연락처',
    '생산완료일시',
    '배송출발일시'
  ];

  let totalQty = 0;
  let totalWt = 0;

  const dataRows = targetOrders.map(order => {
    const qty = parseInt(order.fabricQty, 10) || 0;
    const wt = parseFloat(order.totalWeight) || (qty * (parseFloat(order.fabricWeight) || 0));
    totalQty += qty;
    totalWt += wt;

    return [
      order.id,
      order.clientName,
      order.productName,
      qty,
      wt,
      order.deliveryCar || '',
      order.deliveryDriver || '',
      order.deliveryPhone || '',
      formatToFriendlyDate(order.productionComplete),
      formatToFriendlyDate(order.deliveryStart)
    ];
  });

  const summaryRow = [
    '합계',
    '-',
    '-',
    totalQty,
    totalWt,
    '-',
    '-',
    '-',
    '-',
    '-'
  ];

  const csvLines = [
    titleRow,
    metaRow1,
    metaRow2,
    emptyRow,
    tableHeaders.map(escapeCsv).join(','),
    ...dataRows.map(row => row.map(escapeCsv).join(',')),
    emptyRow,
    summaryRow.map(escapeCsv).join(',')
  ];

  const csvContent = csvLines.join('\r\n');
  const bom = '\uFEFF';
  const blob = new Blob([bom + csvContent], { type: 'text/csv;charset=utf-8;' });
  
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  
  const fileDateStr = new Date().toISOString().split('T')[0];
  link.setAttribute('href', url);
  link.setAttribute('download', `(주)동호산업_배송대기리포트_${fileDateStr}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  
  showToast(`${targetOrders.length}건의 오더가 포함된 배송대기 리포트가 엑셀로 출력되었습니다.`, 'success');
}

// ==========================================================================
// Delivery Report Transaction Statement (거래명세서 3장 출력) Logic
// ==========================================================================

function handleDeliveryCheckboxChange(e) {
  const checkbox = e.target;
  const clientId = checkbox.getAttribute('data-client-id');
  
  if (checkbox.checked) {
    const checkedItems = document.querySelectorAll('.chk-delivery-item:checked');
    let differentClientFound = false;
    for (let item of checkedItems) {
      if (item !== checkbox && item.getAttribute('data-client-id') !== clientId) {
        differentClientFound = true;
        break;
      }
    }
    
    if (differentClientFound) {
      showToast('동일한 거래처의 품목만 선택해 주세요.', 'warning');
      checkbox.checked = false;
    }
  }
  
  updateDeliveryStatementButtonState();
}

function handleDeliverySelectAllChange(e) {
  const selectAll = e.target;
  const checkboxes = document.querySelectorAll('.chk-delivery-item');
  if (checkboxes.length === 0) return;
  
  if (selectAll.checked) {
    const targetClientId = checkboxes[0].getAttribute('data-client-id');
    let excludedCount = 0;
    
    checkboxes.forEach(chk => {
      if (chk.getAttribute('data-client-id') === targetClientId) {
        chk.checked = true;
      } else {
        chk.checked = false;
        excludedCount++;
      }
    });
    
    if (excludedCount > 0) {
      showToast('동일 거래처인 품목들만 자동 선택되었습니다.', 'info');
    }
  } else {
    checkboxes.forEach(chk => {
      chk.checked = false;
    });
  }
  
  updateDeliveryStatementButtonState();
}

function updateDeliveryStatementButtonState() {
  const checkedItems = document.querySelectorAll('.chk-delivery-item:checked');
  const btn = document.getElementById('modal-delivery-btn-statement');
  if (btn) {
    btn.disabled = checkedItems.length === 0;
  }
}

function openDeliveryStatementModal() {
  const checkedItems = document.querySelectorAll('.chk-delivery-item:checked');
  if (checkedItems.length === 0) return;
  
  const orderIds = Array.from(checkedItems).map(chk => chk.getAttribute('data-order-id'));
  const orders = orderIds.map(id => state.orders.find(o => o.id === id)).filter(Boolean);
  
  if (orders.length === 0) return;
  
  const clientId = orders[0].clientId;
  state.activeStatementClient = state.clients.find(c => c.id === clientId) || { 
    name: orders[0].clientName, 
    owner: '', 
    phone: '', 
    address: '',
    bizNo: ''
  };
  
  state.activeStatementSupplier = { 
    name: '(주)동호산업', 
    owner: '최진호', 
    phone: '043-878-6224', 
    address: '충북 음성군 금왕읍 금일로284번길 12', 
    bizNo: '202-87-00266' 
  };
  
  state.activeStatementItems = orders.map(o => ({
    date: o.date || '',
    productName: o.productName,
    productCode: o.productCode || '',
    fabricQty: parseInt(o.fabricQty, 10) || 0,
    totalWeight: parseFloat(o.totalWeight) || 0.0,
    memo: o.memo || '',
    fabricWidth: o.fabricWidth || '',
    fabricLength: o.fabricLength || ''
  }));
  
  const modal = document.getElementById('delivery-statement-modal');
  if (modal) {
    modal.classList.add('active');
  }
  
  renderDeliveryStatementPages();
}

function closeDeliveryStatementModal() {
  const modal = document.getElementById('delivery-statement-modal');
  if (modal) {
    modal.classList.remove('active');
  }
  state.activeStatementClient = null;
  state.activeStatementSupplier = null;
  state.activeStatementItems = null;
}

function downloadDeliveryStatementPdf() {
  const container = document.getElementById('delivery-statement-pages-container');
  if (!container || !state.activeStatementItems) return;

  // 1. Remove active focus to clear caret cursor
  if (document.activeElement) {
    document.activeElement.blur();
  }

  // 2. Add loading state or feedback
  const pdfBtn = document.getElementById('btn-download-delivery-statement-pdf');
  let originalHtml = '';
  if (pdfBtn) {
    originalHtml = pdfBtn.innerHTML;
    pdfBtn.disabled = true;
    pdfBtn.innerHTML = `<i data-lucide="loader-2" class="animate-spin" style="width:16px; height:16px;"></i><span>PDF 생성 중...</span>`;
    lucide.createIcons();
  }

  // 3. Temporarily add printing-statement class to document.body to apply print layout (white background, no scroll, page breaks)
  document.body.classList.add('printing-statement');
  container.classList.add('printing-statement');

  // 4. Configure html2pdf options
  const clientName = state.activeStatementClient ? (state.activeStatementClient.name || '거래처') : '거래처';
  
  // Format today's date as YYYY-MM-DD
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');
  const dateStr = `${yyyy}-${mm}-${dd}`;

  const filename = `거래명세서_${clientName}_${dateStr}.pdf`;
  const marginMm = 10; // margin in mm

  // Render each statement page individually to prevent overlap
  const statementPages = Array.from(container.querySelectorAll('.statement-page'));
  const html2canvasOpts = {
    scale: 2,
    useCORS: true,
    logging: false,
    backgroundColor: '#ffffff',
    ignoreElements: (el) => el.classList.contains('no-print')
  };

  (async function() {
    try {
      const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
      const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
      const pageW = 210 - (marginMm * 2); // A4 width minus margins
      const pageH = 297 - (marginMm * 2); // A4 height minus margins

      for (let i = 0; i < statementPages.length; i++) {
        const pageEl = statementPages[i];
        const canvas = await html2canvas(pageEl, html2canvasOpts);
        const imgData = canvas.toDataURL('image/jpeg', 0.98);

        // Calculate aspect ratio to fit within margins
        const canvasRatio = canvas.width / canvas.height;
        let imgW = pageW;
        let imgH = imgW / canvasRatio;
        if (imgH > pageH) {
          imgH = pageH;
          imgW = imgH * canvasRatio;
        }

        if (i > 0) {
          pdf.addPage('a4', 'portrait');
        }
        pdf.addImage(imgData, 'JPEG', marginMm, marginMm, imgW, imgH);
      }

      pdf.save(filename);

      document.body.classList.remove('printing-statement');
      container.classList.remove('printing-statement');
      if (pdfBtn) {
        pdfBtn.disabled = false;
        pdfBtn.innerHTML = originalHtml;
        lucide.createIcons();
      }
    } catch (err) {
      console.error('PDF Generation Error:', err);
      document.body.classList.remove('printing-statement');
      container.classList.remove('printing-statement');
      if (pdfBtn) {
        pdfBtn.disabled = false;
        pdfBtn.innerHTML = originalHtml;
        lucide.createIcons();
      }
      alert('PDF 생성 중 오류가 발생했습니다.');
    }
  })();
}

function renderDeliveryStatementPages() {
  const container = document.getElementById('delivery-statement-pages-container');
  if (!container || !state.activeStatementItems) return;
  
  let itemRowsHtml = '';
  let totalQty = 0;
  let totalWeight = 0;
  
  state.activeStatementItems.forEach((item, index) => {
    const spec = (item.fabricWidth && item.fabricLength) ? ` (${item.fabricWidth}mm * ${item.fabricLength}M)` : '';
    const qty = parseInt(item.fabricQty, 10) || 0;
    const weight = parseFloat(item.totalWeight) || 0.0;
    totalQty += qty;
    totalWeight += weight;
    
    itemRowsHtml += `
      <tr>
        <td class="item-no-cell" style="text-align: center; width: 5%;">
          <span class="row-num-text">${index + 1}</span>
          <button class="delete-statement-row-btn no-print" onclick="window.deleteStatementRow(${index})" title="삭제">
            <i data-lucide="trash-2" style="width: 12px; height: 12px; color: white;"></i>
          </button>
        </td>
        <td style="text-align: center; font-size: 0.72rem; width: 12%;" contenteditable="true" data-sync="item-date-${index}">${item.date || ''}</td>
        <td style="text-align: left; padding-left: 6px; width: 32%;" contenteditable="true" data-sync="item-name-${index}">${item.productName}${spec}</td>
        <td style="text-align: center; width: 13%;" contenteditable="true" data-sync="item-code-${index}">${item.productCode || ''}</td>
        <td style="text-align: right; padding-right: 6px; width: 10%;" contenteditable="true" data-sync="item-qty-${index}">${qty}</td>
        <td style="text-align: right; padding-right: 6px; width: 11%;" contenteditable="true" data-sync="item-weight-${index}">${weight.toFixed(1)}</td>
        <td style="text-align: left; padding-left: 4px; font-size: 0.72rem; white-space: normal; word-break: break-all; width: 17%;" contenteditable="true" data-sync="item-memo-${index}">${item.memo || ''}</td>
      </tr>
    `;
  });
  
  let emptyRowsHtml = '';
  for (let i = state.activeStatementItems.length; i < 5; i++) {
    emptyRowsHtml += `
      <tr>
        <td style="text-align: center;">${i + 1}</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
      </tr>
    `;
  }
  
  const types = ['보관용', '물류회사용', '거래처용'];
  let finalHtml = '';
  const supplier = state.activeStatementSupplier;
  const client = state.activeStatementClient;
  const today = new Date();
  const todayStr = `${today.getFullYear()}년 ${today.getMonth() + 1}월 ${today.getDate()}일`;
  
  types.forEach(type => {
    finalHtml += `
      <div class="statement-page">
        <div class="statement-header">
          <div class="statement-title">거 래 명 세 서</div>
          <div class="statement-type">${type}</div>
        </div>
        
        <div class="statement-meta">
          <div class="meta-left">
            <table class="statement-party-table">
              <tr>
                <td rowspan="4" class="party-role" style="width: 25px;">공<br>급<br>자</td>
                <td class="party-label" style="width: 60px;">등록번호</td>
                <td colspan="3" class="party-value" style="font-weight: bold; font-size: 0.95rem;" contenteditable="true" data-sync="supplier-bizNo">${supplier.bizNo || ''}</td>
              </tr>
              <tr>
                <td class="party-label">상호(법인)</td>
                <td class="party-value" style="width: 105px;" contenteditable="true" data-sync="supplier-name">${supplier.name || ''}</td>
                <td class="party-label" style="width: 45px;">대표자</td>
                <td class="party-value" contenteditable="true" data-sync="supplier-owner">${supplier.owner || ''}</td>
              </tr>
              <tr>
                <td class="party-label">사업장주소</td>
                <td colspan="3" class="party-value" style="font-size: 0.75rem; line-height: 1.2;" contenteditable="true" data-sync="supplier-address">${supplier.address || ''}</td>
              </tr>
              <tr>
                <td class="party-label">전화번호</td>
                <td colspan="3" class="party-value" contenteditable="true" data-sync="supplier-phone">${supplier.phone || ''}</td>
              </tr>
            </table>
          </div>
          
          <div class="meta-right">
            <table class="statement-party-table">
              <tr>
                <td rowspan="4" class="party-role" style="width: 25px;">공<br>급<br>받<br>는<br>자</td>
                <td class="party-label" style="width: 60px;">등록번호</td>
                <td colspan="3" class="party-value" style="font-weight: bold;" contenteditable="true" data-sync="client-bizNo">${client.bizNo || ''}</td>
              </tr>
              <tr>
                <td class="party-label">상호(법인)</td>
                <td class="party-value" style="width: 105px; font-weight: bold;" contenteditable="true" data-sync="client-name">${client.name || ''}</td>
                <td class="party-label" style="width: 45px;">대표자</td>
                <td class="party-value" contenteditable="true" data-sync="client-owner">${client.owner || ''}</td>
              </tr>
              <tr>
                <td class="party-label">사업장주소</td>
                <td colspan="3" class="party-value" style="font-size: 0.75rem; line-height: 1.2;" contenteditable="true" data-sync="client-address">${client.address || ''}</td>
              </tr>
              <tr>
                <td class="party-label">전화번호</td>
                <td colspan="3" class="party-value" contenteditable="true" data-sync="client-phone">${client.phone || ''}</td>
              </tr>
            </table>
          </div>
        </div>
        
        <div class="statement-info-bar">
          <span>일자: ${todayStr}</span>
          <span style="float: right;">아래와 같이 거래합니다.</span>
        </div>

        <table class="statement-items-table">
          <thead>
            <tr>
              <th style="width: 5%; text-align: center;">No</th>
              <th style="width: 12%; text-align: center;">일자</th>
              <th style="width: 32%; text-align: center;">품명(사양)</th>
              <th style="width: 13%; text-align: center;">제품코드</th>
              <th style="width: 10%; text-align: center;">수량(롤)</th>
              <th style="width: 11%; text-align: center;">중량(kg)</th>
              <th style="width: 17%; text-align: center;">비고</th>
            </tr>
          </thead>
          <tbody>
            ${itemRowsHtml}
            ${emptyRowsHtml}
            <tr class="summary-row">
              <td colspan="4" style="text-align: center; font-weight: bold;">합 계</td>
              <td style="text-align: right; padding-right: 6px; font-weight: bold;" class="statement-total-qty">${totalQty.toLocaleString()} 롤</td>
              <td style="text-align: right; padding-right: 6px; font-weight: bold;" class="statement-total-weight">${totalWeight.toFixed(1)} kg</td>
              <td></td>
            </tr>
          </tbody>
        </table>
        
        <div class="statement-signature">
          <div class="sign-text">인수자 성명: _______________________ (서명 또는 인)</div>
        </div>
      </div>
    `;
  });
  
  container.innerHTML = finalHtml;
  lucide.createIcons();
}

function addManualItemToStatement() {
  if (!state.activeStatementItems) return;
  const today = new Date().toISOString().split('T')[0];
  state.activeStatementItems.push({
    date: today,
    productName: '수기 품목',
    productCode: '',
    fabricQty: 0,
    totalWeight: 0.0,
    memo: ''
  });
  renderDeliveryStatementPages();
}

window.deleteStatementRow = function(index) {
  if (!state.activeStatementItems) return;
  state.activeStatementItems.splice(index, 1);
  renderDeliveryStatementPages();
};

function handleStatementContainerInput(e) {
  const syncKey = e.target.getAttribute('data-sync');
  if (!syncKey) return;
  
  const val = e.target.innerText;
  
  if (syncKey.startsWith('supplier-')) {
    const field = syncKey.replace('supplier-', '');
    if (state.activeStatementSupplier) {
      state.activeStatementSupplier[field] = val;
    }
    document.querySelectorAll(`[data-sync="supplier-${field}"]`).forEach(el => {
      if (el !== e.target) el.innerText = val;
    });
  } else if (syncKey.startsWith('client-')) {
    const field = syncKey.replace('client-', '');
    if (state.activeStatementClient) {
      state.activeStatementClient[field] = val;
    }
    document.querySelectorAll(`[data-sync="client-${field}"]`).forEach(el => {
      if (el !== e.target) el.innerText = val;
    });
  } else if (syncKey.startsWith('item-')) {
    const parts = syncKey.split('-');
    if (parts.length >= 3) {
      const field = parts[1];
      const rowIndex = parseInt(parts[2], 10);
      
      const item = state.activeStatementItems[rowIndex];
      if (item) {
        if (field === 'qty') {
          item.fabricQty = parseInt(val, 10) || 0;
        } else if (field === 'weight') {
          item.totalWeight = parseFloat(val) || 0.0;
        } else if (field === 'name') {
          item.productName = val;
        } else if (field === 'code') {
          item.productCode = val;
        } else if (field === 'date') {
          item.date = val;
        } else if (field === 'memo') {
          item.memo = val;
        }
      }
      
      document.querySelectorAll(`[data-sync="${syncKey}"]`).forEach(el => {
        if (el !== e.target) el.innerText = val;
      });
      
      if (field === 'qty' || field === 'weight') {
        let totalQty = 0;
        let totalWeight = 0;
        state.activeStatementItems.forEach(it => {
          totalQty += parseInt(it.fabricQty, 10) || 0;
          totalWeight += parseFloat(it.totalWeight) || 0.0;
        });
        
        document.querySelectorAll('.statement-total-qty').forEach(el => {
          el.textContent = `${totalQty.toLocaleString()} 롤`;
        });
        document.querySelectorAll('.statement-total-weight').forEach(el => {
          el.textContent = `${totalWeight.toFixed(1)} kg`;
        });
      }
    }
  }
}

// Open and render the Delivery Completed Report Modal
function openDeliveryCompletedReportModal() {
  const modal = document.getElementById('delivery-completed-report-modal');
  if (!modal) return;

  // Initialize start/end dates if empty: past 30 days to today
  if (!document.getElementById('delivery-completed-report-start-date').value) {
    const today = new Date();
    const past30Days = new Date();
    past30Days.setDate(today.getDate() - 30);
    
    document.getElementById('delivery-completed-report-start-date').value = past30Days.toISOString().split('T')[0];
    document.getElementById('delivery-completed-report-end-date').value = today.toISOString().split('T')[0];
  }

  renderDeliveryCompletedReportModalContent();

  // Open Modal
  modal.classList.add('active');

  // Start 10-minute auto refresh interval
  if (state.deliveryCompletedReportInterval) clearInterval(state.deliveryCompletedReportInterval);
  state.deliveryCompletedReportInterval = setInterval(() => {
    renderDeliveryCompletedReportModalContent();
  }, 600000); // 10 minutes
}

// Close the Delivery Completed Report Modal
function closeDeliveryCompletedReportModal() {
  const modal = document.getElementById('delivery-completed-report-modal');
  if (modal) modal.classList.remove('active');
  if (state.deliveryCompletedReportInterval) {
    clearInterval(state.deliveryCompletedReportInterval);
    state.deliveryCompletedReportInterval = null;
  }
}

// Render content inside Delivery Completed Report Modal
function renderDeliveryCompletedReportModalContent() {
  const startDateStr = document.getElementById('delivery-completed-report-start-date').value;
  const endDateStr = document.getElementById('delivery-completed-report-end-date').value;
  
  // Parse ranges (start from midnight of start, end at end of day)
  const startDate = startDateStr ? new Date(startDateStr + 'T00:00:00') : null;
  const endDate = endDateStr ? new Date(endDateStr + 'T23:59:59') : null;

  // Filter orders: completed AND within date range
  let targetOrders = state.orders.filter(o => {
    if (o.status !== 'completed') return false;
    if (!o.deliveryComplete) return false;
    const completeDate = parseDateStringToDate(o.deliveryComplete);
    if (!completeDate) return false;
    
    let passStart = true;
    let passEnd = true;
    if (startDate) passStart = (completeDate >= startDate);
    if (endDate) passEnd = (completeDate <= endDate);
    
    return passStart && passEnd;
  });

  // Sort orders: most recently completed first
  targetOrders.sort((a, b) => {
    const dateA = a.deliveryComplete ? new Date(a.deliveryComplete) : new Date(0);
    const dateB = b.deliveryComplete ? new Date(b.deliveryComplete) : new Date(0);
    return dateB - dateA;
  });

  // Calculate KPIs
  const completedCount = targetOrders.length;
  let completedRolls = 0;
  let completedWeight = 0;
  targetOrders.forEach(o => {
    completedRolls += (parseInt(o.fabricQty, 10) || 0);
    completedWeight += parseFloat(o.totalWeight) || ((parseInt(o.fabricQty, 10) || 0) * (parseFloat(o.fabricWeight) || 0));
  });

  document.getElementById('delivery-completed-kpi-count').textContent = `${completedCount}건`;
  document.getElementById('delivery-completed-kpi-rolls').textContent = `총 ${completedRolls.toLocaleString()} 롤`;

  document.getElementById('delivery-completed-kpi-weight').textContent = `${completedWeight.toLocaleString()} kg`;
  document.getElementById('delivery-completed-kpi-tons').textContent = `${(completedWeight / 1000).toFixed(2)} 톤 (Tons)`;

  // Render Table Rows
  const tableBody = document.getElementById('delivery-completed-report-table-body');
  tableBody.innerHTML = '';

  if (targetOrders.length === 0) {
    tableBody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding: 40px; color: var(--text-muted);">해당 기간 내 배송완료된 오더가 없습니다.</td></tr>';
  } else {
    targetOrders.forEach(order => {
      const driverInfo = order.deliveryCar 
        ? `${order.deliveryCar} / ${order.deliveryDriver} (${order.deliveryPhone})` 
        : '-';

      const startCol = formatToFriendlyDate(order.deliveryStart);
      const completeCol = formatToFriendlyDate(order.deliveryComplete);
      const memo = order.memo ? order.memo : '-';
      const qty = parseInt(order.fabricQty, 10) || 0;
      const totalWt = parseFloat(order.totalWeight) || (qty * (parseFloat(order.fabricWeight) || 0));

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="font-weight: 700; color: var(--accent-cyan); font-family: monospace;">${order.id}</td>
        <td style="font-weight: 600;">${order.clientName}</td>
        <td><span class="product-name-link" onclick="openOrderDetailAndCloseDeliveryCompletedReport('${order.id}')">${order.productName}</span></td>
        <td style="text-align: right; font-weight: 600;">${qty}</td>
        <td style="text-align: right; font-weight: 600;">${totalWt.toFixed(1)}</td>
        <td style="font-size: 0.76rem; color: var(--text-secondary); white-space: normal; word-break: break-all; max-width: 200px; line-height: 1.3;">${memo}</td>
        <td>${driverInfo}</td>
        <td>${startCol}</td>
        <td>${completeCol}</td>
      `;
      tableBody.appendChild(tr);
    });
  }

  document.getElementById('delivery-completed-report-generated-date').textContent = `출력 일시: ${new Date().toLocaleString('ko-KR')}`;
  lucide.createIcons();
}

// Export delivery completed report orders to Excel (CSV with UTF-8 BOM)
function exportDeliveryCompletedOrdersToExcel() {
  const startDateStr = document.getElementById('delivery-completed-report-start-date').value;
  const endDateStr = document.getElementById('delivery-completed-report-end-date').value;
  
  const startDate = startDateStr ? new Date(startDateStr + 'T00:00:00') : null;
  const endDate = endDateStr ? new Date(endDateStr + 'T23:59:59') : null;

  const targetOrders = state.orders.filter(o => {
    if (o.status !== 'completed') return false;
    if (!o.deliveryComplete) return false;
    const completeDate = parseDateStringToDate(o.deliveryComplete);
    if (!completeDate) return false;
    
    let passStart = true;
    let passEnd = true;
    if (startDate) passStart = (completeDate >= startDate);
    if (endDate) passEnd = (completeDate <= endDate);
    
    return passStart && passEnd;
  });

  if (targetOrders.length === 0) {
    showToast('엑셀로 출력할 배송완료된 오더가 없습니다.', 'info');
    return;
  }

  const escapeCsv = (val) => {
    if (val === undefined || val === null) return '';
    let str = String(val);
    str = str.replace(/"/g, '""');
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str}"`;
    }
    return str;
  };

  const todayStr = new Date().toLocaleString('ko-KR');
  const titleRow = `"[배 송 완 료 리 포 트]"`;
  const metaRow1 = `출력일시,${escapeCsv(todayStr)}`;
  const metaRow2 = `작성부서,(주)동호산업 생산물류팀`;
  const metaRow3 = `조회기간,${startDateStr || '전체'} ~ ${endDateStr || '전체'}`;
  const emptyRow = ``;

  const tableHeaders = [
    '오더번호',
    '거래처명',
    '제품명',
    '수량(롤)',
    '총중량(kg)',
    '차량번호',
    '기사성명',
    '연락처',
    '생산완료일시',
    '배송출발일시',
    '배송완료일시'
  ];

  let totalQty = 0;
  let totalWt = 0;

  const dataRows = targetOrders.map(order => {
    const qty = parseInt(order.fabricQty, 10) || 0;
    const wt = parseFloat(order.totalWeight) || (qty * (parseFloat(order.fabricWeight) || 0));
    totalQty += qty;
    totalWt += wt;

    return [
      order.id,
      order.clientName,
      order.productName,
      qty,
      wt,
      order.deliveryCar || '',
      order.deliveryDriver || '',
      order.deliveryPhone || '',
      formatToFriendlyDate(order.productionComplete),
      formatToFriendlyDate(order.deliveryStart),
      formatToFriendlyDate(order.deliveryComplete)
    ];
  });

  const summaryRow = [
    '합계',
    '-',
    '-',
    totalQty,
    totalWt,
    '-',
    '-',
    '-',
    '-',
    '-',
    '-'
  ];

  const csvLines = [
    titleRow,
    metaRow1,
    metaRow2,
    metaRow3,
    emptyRow,
    tableHeaders.map(escapeCsv).join(','),
    ...dataRows.map(row => row.map(escapeCsv).join(',')),
    emptyRow,
    summaryRow.map(escapeCsv).join(',')
  ];

  const csvContent = csvLines.join('\r\n');
  const bom = '\uFEFF';
  const blob = new Blob([bom + csvContent], { type: 'text/csv;charset=utf-8;' });
  
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  
  const fileDateStr = new Date().toISOString().split('T')[0];
  link.setAttribute('href', url);
  link.setAttribute('download', `(주)동호산업_배송완료리포트_${fileDateStr}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  
  showToast(`${targetOrders.length}건의 오더가 포함된 배송완료 리포트가 엑셀로 출력되었습니다.`, 'success');
}

// Open order detail and close delivery completed report modal
function openOrderDetailAndCloseDeliveryCompletedReport(orderId) {
  closeDeliveryCompletedReportModal();
  openOrderDetail(orderId);
}

// Render Production Schedule List inside Modal Table
function renderProductionSchedule() {
  const container = document.getElementById('schedule-table-body');
  const emptyMessage = document.getElementById('schedule-empty');
  const modalTitleSpan = document.querySelector('#schedule-modal .report-date');
  const saveBtn = document.getElementById('btn-save-schedule');
  
  if (!container) return;

  // Clear previous rows
  container.innerHTML = '';

  const isCurrent = !state.selectedScheduleId || state.selectedScheduleId === 'current';

  if (isCurrent) {
    if (saveBtn) {
      saveBtn.removeAttribute('disabled');
      saveBtn.style.opacity = '1';
      saveBtn.title = "현재 생산 순서 스케줄을 고정하여 저장하고 PDF로 다운로드합니다.";
    }
    if (modalTitleSpan) {
      modalTitleSpan.innerHTML = '대기 중인 오더의 생산 우선순위를 설정합니다. (드래그하여 순서 변경 가능)';
      modalTitleSpan.style.color = 'var(--text-secondary)';
    }

    // Filter pending orders matching the selected production line
    let pendingOrders = state.orders.filter(
      o => o.status === 'pending' && (o.productionLine || 'SB2라인') === state.scheduleLineFilter
    );

    // Sort them
    pendingOrders.sort((a, b) => {
      const qA = a.queueOrder !== undefined ? a.queueOrder : 999999;
      const qB = b.queueOrder !== undefined ? b.queueOrder : 999999;
      if (qA !== qB) return qA - qB;
      return new Date(a.date) - new Date(b.date) || a.id.localeCompare(b.id);
    });

    if (pendingOrders.length === 0) {
      emptyMessage.style.display = 'block';
      if (saveBtn) saveBtn.setAttribute('disabled', 'true');
      return;
    }

    emptyMessage.style.display = 'none';

    // Render rows with drag and drop
    pendingOrders.forEach((order, index) => {
      const tr = document.createElement('tr');
      tr.setAttribute('draggable', 'true');
      tr.dataset.orderId = order.id;

      // Drag events
      tr.addEventListener('dragstart', (e) => {
        tr.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', order.id);
      });

      tr.addEventListener('dragend', () => {
        tr.classList.remove('dragging');
        container.querySelectorAll('tr').forEach(r => r.classList.remove('drag-over'));
      });

      tr.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!tr.classList.contains('dragging')) {
          tr.classList.add('drag-over');
        }
      });

      tr.addEventListener('dragleave', () => {
        tr.classList.remove('drag-over');
      });

      tr.addEventListener('drop', (e) => {
        e.preventDefault();
        tr.classList.remove('drag-over');
        const draggedId = e.dataTransfer.getData('text/plain');
        if (draggedId && draggedId !== order.id) {
          reorderScheduleItems(draggedId, order.id);
        }
      });

      const specs = getOrderSpecs(order);
      const memo = order.memo ? order.memo : '-';
      const totalWt = parseFloat(order.totalWeight) || (order.fabricQty * (parseFloat(order.fabricWeight) || 0));

      tr.innerHTML = `
        <td style="text-align: center;"><span class="schedule-rank-badge">${index + 1}</span></td>
        <td><span class="order-id" style="font-family: var(--font-display); font-weight: 700; color: var(--text-muted); font-size: 0.74rem;">${order.id}</span></td>
        <td><span class="client-name-tag" style="font-weight: 600; color: var(--accent-green); font-size: 0.78rem;">${order.clientName}</span></td>
        <td><span class="product-name-link" style="font-weight: 700; color: var(--text-primary); font-size: 0.82rem; cursor: pointer; text-decoration: underline; text-underline-offset: 3px;" onclick="openOrderDetailAndCloseSchedule('${order.id}')">${specs.productName}</span></td>
        <td style="font-size: 0.76rem; color: var(--text-secondary); white-space: normal; word-break: break-all; max-width: 220px; line-height: 1.3;">${memo}</td>
        <td style="text-align: right; font-weight: 600; font-size: 0.8rem;">${order.fabricQty}롤</td>
        <td style="text-align: right; font-weight: 600; font-size: 0.8rem;">${totalWt.toFixed(1)} kg</td>
        <td style="font-size: 0.78rem;">${order.dueDate || '-'}</td>
        <td style="text-align: center; cursor: grab;" class="no-print">
          <i data-lucide="grip-vertical" style="color: var(--text-muted); width: 18px; height: 18px;"></i>
        </td>
      `;

      container.appendChild(tr);
    });
  } else {
    // Render past saved schedule
    if (saveBtn) {
      saveBtn.setAttribute('disabled', 'true');
      saveBtn.style.opacity = '0.5';
      saveBtn.title = "이미 고정 및 저장된 과거 스케줄입니다.";
    }
    
    const saved = state.savedSchedules.find(s => s.id === state.selectedScheduleId);
    if (modalTitleSpan && saved) {
      modalTitleSpan.innerHTML = `고정된 과거 생산 스케줄을 조회 중입니다. <span style="color: var(--accent-orange); font-weight: 700;">(생성넘버: ${saved.generationNo})</span>`;
    }

    if (!saved || !saved.orders || saved.orders.length === 0) {
      emptyMessage.style.display = 'block';
      return;
    }

    emptyMessage.style.display = 'none';

    saved.orders.forEach((order) => {
      const tr = document.createElement('tr');
      tr.setAttribute('draggable', 'false');
      
      let totalWtStr = '-';
      if (order.totalWeight !== undefined) {
        totalWtStr = `${parseFloat(order.totalWeight).toFixed(1)} kg`;
      } else {
        const origOrder = state.orders.find(o => o.id === order.orderId);
        if (origOrder) {
          const calculatedWt = parseFloat(origOrder.totalWeight) || (origOrder.fabricQty * (parseFloat(origOrder.fabricWeight) || 0));
          totalWtStr = `${calculatedWt.toFixed(1)} kg`;
        }
      }
      
      tr.innerHTML = `
        <td style="text-align: center;"><span class="schedule-rank-badge" style="background: rgba(255,255,255,0.06); color: var(--text-secondary);">${order.rank}</span></td>
        <td><span class="order-id" style="font-family: var(--font-display); font-weight: 700; color: var(--text-muted); font-size: 0.74rem;">${order.orderId}</span></td>
        <td><span class="client-name-tag" style="font-weight: 600; color: var(--accent-green); font-size: 0.78rem;">${order.clientName}</span></td>
        <td><span style="font-weight: 600; color: var(--text-secondary); font-size: 0.82rem;">${order.productName}</span></td>
        <td style="font-size: 0.76rem; color: var(--text-secondary); white-space: normal; word-break: break-all; max-width: 220px; line-height: 1.3;">${order.memo || '-'}</td>
        <td style="text-align: right; font-weight: 600; font-size: 0.8rem;">${order.fabricQty}롤</td>
        <td style="text-align: right; font-weight: 600; font-size: 0.8rem;">${totalWtStr}</td>
        <td style="font-size: 0.78rem;">${order.dueDate || '-'}</td>
        <td style="text-align: center; color: var(--text-muted); font-size: 0.76rem;" class="no-print">-</td>
      `;
      container.appendChild(tr);
    });
  }

  lucide.createIcons();
}

// Reorder items in the production schedule sequence
function reorderScheduleItems(draggedId, targetId) {
  if (draggedId === targetId) return;

  let pendingOrders = state.orders.filter(
    o => o.status === 'pending' && (o.productionLine || 'SB2라인') === state.scheduleLineFilter
  );

  pendingOrders.sort((a, b) => {
    const qA = a.queueOrder !== undefined ? a.queueOrder : 999999;
    const qB = b.queueOrder !== undefined ? b.queueOrder : 999999;
    if (qA !== qB) return qA - qB;
    return new Date(a.date) - new Date(b.date) || a.id.localeCompare(b.id);
  });

  const draggedIndex = pendingOrders.findIndex(o => o.id === draggedId);
  const targetIndex = pendingOrders.findIndex(o => o.id === targetId);
  if (draggedIndex === -1 || targetIndex === -1) return;

  const [draggedItem] = pendingOrders.splice(draggedIndex, 1);
  pendingOrders.splice(targetIndex, 0, draggedItem);

  const promises = pendingOrders.map((order, index) => {
    order.queueOrder = index;
    return db.collection('orders').doc(order.id).update({ queueOrder: index })
      .catch(err => console.error(`Error updating queueOrder for order ${order.id}:`, err));
  });

  Promise.all(promises).then(() => {
    renderProductionSchedule();
    showToast('생산 순서 스케줄이 성공적으로 변경되었습니다.', 'success');
  });
}

// Extract and fallback parse properties from order object
function getOrderSpecs(order) {
  const color = order.fabricColor || '화이트';
  const gsm = parseInt(order.fabricGsm) || 60;
  const width = parseInt(order.fabricWidth) || 1600;
  const length = parseInt(order.fabricLength) || 1000;
  const weight = parseFloat(order.fabricWeight) || 45;
  const clientName = order.clientName || '거래처';
  
  let optionCode = '1';
  const prodName = order.productName || '';
  const match = prodName.match(/부직포 [A-Z]+-(\d+)_/);
  if (match && match[1]) {
    optionCode = match[1];
  }

  const englishColor = getColorCode(color);
  const colorWithOption = `${englishColor}-${optionCode}`;
  const reconstructedName = `부직포 ${colorWithOption}_${gsm}GSM_${width}mm x ${length}m (${weight}kg)`;

  return {
    color,
    optionCode,
    width,
    gsm,
    clientName,
    productName: order.productName || reconstructedName
  };
}

// Load past locked schedules from Firestore
function loadPastSchedules() {
  return db.collection('schedules')
    .orderBy('createdAt', 'desc')
    .get()
    .then(snapshot => {
      state.savedSchedules = [];
      snapshot.forEach(doc => {
        state.savedSchedules.push(doc.data());
      });
      
      const select = document.getElementById('select-past-schedule');
      if (select) {
        select.innerHTML = '<option value="current">현재 대기 스케줄</option>';
        state.savedSchedules.forEach(sched => {
          if (sched.productionLine === state.scheduleLineFilter) {
            const opt = document.createElement('option');
            opt.value = sched.id;
            opt.textContent = `[고정] ${sched.displayTime}`;
            select.appendChild(opt);
          }
        });
        select.value = state.selectedScheduleId;
      }
    })
    .catch(err => {
      console.error("Error loading past schedules:", err);
    });
}

// Lock and save current schedule to Firestore, and trigger PDF download
function saveCurrentSchedule() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const HH = String(now.getHours()).padStart(2, '0');
  const MM = String(now.getMinutes()).padStart(2, '0');
  const SS = String(now.getSeconds()).padStart(2, '0');
  
  const generationNo = `${yyyy}${mm}${dd}-${HH}${MM}${SS}`;
  const displayTime = `${yyyy}-${mm}-${dd} ${HH}:${MM}:${SS}`;

  let pendingOrders = state.orders.filter(
    o => o.status === 'pending' && (o.productionLine || 'SB2라인') === state.scheduleLineFilter
  );

  pendingOrders.sort((a, b) => {
    const qA = a.queueOrder !== undefined ? a.queueOrder : 999999;
    const qB = b.queueOrder !== undefined ? b.queueOrder : 999999;
    if (qA !== qB) return qA - qB;
    return new Date(a.date) - new Date(b.date) || a.id.localeCompare(b.id);
  });

  if (pendingOrders.length === 0) {
    showToast('고정 및 저장할 대기 오더가 없습니다.', 'warning');
    return;
  }

  showToast('현재 스케줄을 고정하여 저장하고 있습니다...', 'info');

  const scheduleData = {
    id: generationNo,
    generationNo: generationNo,
    displayTime: displayTime,
    productionLine: state.scheduleLineFilter,
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    orders: pendingOrders.map((order, idx) => {
      const specs = getOrderSpecs(order);
      const totalWt = parseFloat(order.totalWeight) || (order.fabricQty * (parseFloat(order.fabricWeight) || 0));
      return {
        rank: idx + 1,
        orderId: order.id,
        clientName: order.clientName,
        productName: specs.productName,
        memo: order.memo || '-',
        fabricQty: order.fabricQty,
        totalWeight: totalWt,
        dueDate: order.dueDate || '-'
      };
    })
  };

  db.collection('schedules').doc(generationNo).set(scheduleData)
    .then(() => {
      showToast(`스케줄 고정 완료! 생성넘버: ${generationNo}`, 'success');
      
      state.selectedScheduleId = generationNo;
      loadPastSchedules().then(() => {
        renderProductionSchedule();
        
        // Auto-download PDF
        downloadScheduleAsPdf();
      });
    })
    .catch(err => {
      console.error("Error saving schedule:", err);
      showToast("스케줄 고정에 실패했습니다: " + err.message, "danger");
    });
}

// Generate and save the PDF of current or past schedule
function downloadScheduleAsPdf() {
  const modalContent = document.querySelector('#schedule-modal .report-modal-content');
  if (!modalContent) return;

  if (document.activeElement) {
    document.activeElement.blur();
  }

  const printBtn = document.getElementById('modal-schedule-btn-print');
  let originalHtml = '';
  if (printBtn) {
    originalHtml = printBtn.innerHTML;
    printBtn.disabled = true;
    printBtn.innerHTML = `<i data-lucide="loader-2" class="animate-spin" style="width:16px; height:16px;"></i><span>PDF 생성 중...</span>`;
    lucide.createIcons();
  }

  document.body.classList.add('printing-schedule');
  modalContent.classList.add('printing-schedule');

  let scheduleTitle = `생산스케줄_${state.scheduleLineFilter}`;
  if (state.selectedScheduleId && state.selectedScheduleId !== 'current') {
    scheduleTitle += `_고정_${state.selectedScheduleId}`;
  } else {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dateStr = `${yyyy}${mm}${dd}`;
    scheduleTitle += `_현재_${dateStr}`;
  }
  const filename = `${scheduleTitle}.pdf`;

  const html2canvasOpts = {
    scale: 2,
    useCORS: true,
    logging: false,
    backgroundColor: '#ffffff',
    ignoreElements: (el) => el.classList.contains('no-print') || el.tagName === 'BUTTON' || el.id === 'btn-close-schedule'
  };

  setTimeout(async () => {
    try {
      const canvas = await html2canvas(modalContent, html2canvasOpts);
      const imgData = canvas.toDataURL('image/png');

      const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
      const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
      
      const marginMm = 10;
      const pageW = 297 - (marginMm * 2); 
      const pageH = 210 - (marginMm * 2); 

      const canvasRatio = canvas.width / canvas.height;
      let imgW = pageW;
      let imgH = imgW / canvasRatio;
      
      if (imgH > pageH) {
        imgH = pageH;
        imgW = imgH * canvasRatio;
      }

      pdf.addImage(imgData, 'PNG', marginMm, marginMm, imgW, imgH);
      pdf.save(filename);

      document.body.classList.remove('printing-schedule');
      modalContent.classList.remove('printing-schedule');
      if (printBtn) {
        printBtn.disabled = false;
        printBtn.innerHTML = originalHtml;
        lucide.createIcons();
      }
    } catch (err) {
      console.error('Schedule PDF Generation Error:', err);
      document.body.classList.remove('printing-schedule');
      modalContent.classList.remove('printing-schedule');
      if (printBtn) {
        printBtn.disabled = false;
        printBtn.innerHTML = originalHtml;
        lucide.createIcons();
      }
      alert('스케줄 PDF 생성 중 오류가 발생했습니다.');
    }
  }, 100);
}

// ============================================================================
// AI CHATBOT WIDGET: BBANGDAERI AI ASSISTANT
// ============================================================================

const chatbotSuggestions = [
  { text: "📦 오더 등록/수정 방법", type: "order" },
  { text: "🏭 생산 라인 제한폭", type: "line" },
  { text: "📍 주소로 위치 검색", type: "geocode" },
  { text: "🚚 배송 승인 및 트래킹", type: "delivery" },
  { text: "🔄 되돌리기 (롤백)", type: "rollback" },
  { text: "📊 리포트 및 스케줄러", type: "report" }
];

const chatbotKB = {
  welcome: "안녕하세요! (주)동호산업 MES 안내 도우미 **빵대리 AI**입니다. 🤖\n시스템 사용법이나 기능에 대해 궁금한 점을 물어보세요!\n\n아래의 **추천 질문 칩**을 누르시거나 직접 질문을 입력해 주세요.",
  fallback: "죄송합니다. 질문하신 내용에 대한 답변을 찾지 못했습니다. 😢\n혹시 아래 주제 중 궁금하신 내용이 있으신가요?\n\n- **오더 등록/수정**\n- **생산 라인 제한 (SB1/SB2)**\n- **주소로 거래처 위치 찾기**\n- **배송 승인 및 차량 등록**\n- **작업 단계 되돌리기(롤백)**\n- **스케줄러 순서 조정**",
  order: `**📦 오더 등록 및 수정 방법 안내**

1. **오더 등록**:
   - 좌측 메뉴에서 거래처를 선택하고 **[거래처 오더 목록 보기]** 버튼을 클릭합니다.
   - 우측 상단의 **[새 오더 등록]** 버튼을 누르면 오더 등록 폼이 나타납니다.
   - 색상, 평량(GSM), 폭, 길이 등을 입력하고 **[오더 등록 완료]**를 누르면 저장됩니다.

2. **단일 롤 중량 및 총중량 자동 계산**:
   - 평량, 폭, 길이를 입력하는 즉시 다음 공식에 의해 단일 롤 중량이 자동 계산됩니다:
     $$\\text{중량(kg)} = \\frac{\\text{GSM} \\times \\text{폭(mm)} \\times \\text{길이(m)}}{1,000,000}$$
   - 입력 수량에 맞춰 총중량도 소수점 2자리까지 정밀하게 자동 계산됩니다.

3. **오더 수정**:
   - **대기 (Pending)** 상태인 오더만 수정할 수 있습니다.
   - 오더 목록에서 **연필 수정 아이콘**을 클릭하거나, 상세 모달창 하단의 **[수정]** 버튼을 누르면 정보가 수정됩니다.
   - 생산이 이미 시작된 오더(생산중, 배송중 등)는 수정이 불가능합니다.`,
  line: `**🏭 생산 라인별 규격 제한 안내**

(주)동호산업은 설비 스펙에 따라 2개의 생산 라인별 최대 폭 제한을 엄격히 적용합니다.

1. **SB1라인 (Line 1)**:
   - 최대 생산 가능 폭: **3,500 mm (3.5M)**
   - 대형 폭 부직포 오더에 배정됩니다.

2. **SB2라인 (Line 2) [기본값]**:
   - 최대 생산 가능 폭: **2,800 mm (2.8M)**

⚠️ **유효성 검증**:
- 오더 등록 폼에서 라인을 선택하면 폭 입력란의 최대 제한치가 자동으로 세팅됩니다.
- 만약 제한을 초과하는 폭을 강제로 기입하고 등록을 시도하면 **"SB1라인의 최대 생산 가능 폭은 3,500mm입니다"**라는 경고 메시지와 함께 등록이 차단됩니다.`,
  geocode: `**📍 주소로 거래처 위치 찾기 안내**

지도 상의 좌표를 직접 마우스로 클릭하지 않고 주소 입력만으로 거래처 위치를 등록할 수 있습니다.

1. **주소 입력 검색**:
   - 거래처 등록/수정 화면의 **'소재지 및 메모'** 입력란에 정확한 지명이나 도로명 주소(예: \`충북 음성군 금왕읍 금일로284번길 12\`)를 기입합니다.
   - 우측의 **[위치 찾기]** 단추를 누릅니다.

2. **지오코딩 및 지도 연동**:
   - 좌표가 자동으로 계산되어 위도(Lat)/경도(Lng) 칸에 주입됩니다.
   - 지도가 해당 주소를 중심으로 줌 인(zoom)하고, 맵상에 하늘색 **임시 위치 확인 핀**이 표시되어 결과를 눈으로 확인시켜 줍니다.
   - 거래처 저장 완료 혹은 취소 시 임시 핀은 자동으로 깨끗하게 정리됩니다.`,
  delivery: `**🚚 배송 시작 및 차량/기사 승인 안내**

생산이 완료된 오더는 배송대기 단계로 이행하며, 배송 기사 정보가 채워져야 출발할 수 있습니다.

1. **배송 차량 및 기사 등록**:
   - 오더 상태가 **배송대기 (shipping_pending)**가 되면, 오더 상세 모달 내부에 배송 기사 정보 등록 영역이 동적으로 생성됩니다.
   - **차량번호, 기사님 성명, 기사 연락처**를 모두 입력해야만 비활성화되어 있던 **[배송 시작]** 버튼이 온전하게 활성화됩니다.

2. **배송 시작 및 트랙 시뮬레이션**:
   - [배송 시작] 버튼을 누르는 순간 배송 상태로 바뀌며, 중앙 물류센터에서 해당 거래처 핀까지 파란색 경로선이 그려지고 **대형 트럭 아이콘이 실시간 주행**하는 물류 시뮬레이션이 시작됩니다.
   - 시뮬레이션 주행이 완료되면 오더 상태가 자동으로 **완료 (completed)** 상태로 전환됩니다.`,
  rollback: `**🔄 작업 취소 및 오더 상태 되돌리기(롤백) 안내**

작업 실수나 클릭 오동작으로 단계를 잘못 넘긴 경우, 안전하게 이전 상태로 되돌릴 수 있습니다.

1. **롤백 규칙**:
   - 대기(\`pending\`) 상태를 제외한 모든 오더 상세 보기 창 하단에 **[이전 단계로 되돌리기]** 버튼이 제공됩니다.

2. **단계별 청소 범위**:
   - **생산중 ➔ 대기**: 생산 시작 시간 및 생산 시작 작업자(\`startedBy\`) 기록이 초기화됩니다.
   - **배송대기 ➔ 생산중**: 배송 및 생산 완료 타임스탬프가 지워지며, 지도 상의 **실시간 배송 트럭 시뮬레이션 애니메이션 및 타이머 인터벌이 즉시 중단 및 제거**됩니다.
   - **완료 ➔ 배송대기**: 배송 완료 시간이 초기화되며 배송대기(shipped) 상태로 복구됩니다.`,
  report: `**📊 스케줄러 및 보고서 활용 방법 안내**

1. **드래그 앤 드롭 생산 스케줄러**:
   - 오더 현황판 상단의 **[생산 스케줄]** 버튼을 누르면 넓은 모달 스케줄러가 활성화됩니다.
   - 대기(\`pending\`) 오더 행을 마우스로 잡고 **위아래로 드래그**하여 직관적으로 가동 순서를 정렬할 수 있습니다.
   - 조정하는 즉시 Firestore를 통해 전 작업장의 대기판 정렬 순위가 실시간 동기화됩니다.
   - 스케줄러 내 **[인쇄 / PDF 저장]** 클릭 시, 드래그 핸들과 조작 버튼이 자동으로 가려진 깔끔한 생산 배정표가 A4 1장에 맞춰 자동 인쇄됩니다.

2. **보고서 분리 및 상세 연동**:
   - **생산 리포트**: 미완료 오더를 라인별(SB1/SB2)로 분리 통계 집계하며, 테이블 내 제품 사양을 클릭하면 해당 오더 상세 모달로 즉시 연결됩니다.
   - **배송대기 / 배송완료 리포트**: 활성 상태의 배송대기 리포트와 기간 지정을 통해 톤수와 건수를 요약하는 배송완료 리포트가 이원화되어 운영됩니다.`
};

function getChatbotResponse(question) {
  const q = question.toLowerCase();
  
  if (q.includes("등록") || q.includes("수정") || q.includes("작성") || q.includes("중량") || q.includes("총중량") || q.includes("gsm") || q.includes("평량") || q.includes("폭") || q.includes("길이") || q.includes("입력")) {
    if (q.includes("주소") || q.includes("위치") || q.includes("지도") || q.includes("좌표") || q.includes("지오")) {
      return chatbotKB.geocode;
    }
    return chatbotKB.order;
  }
  if (q.includes("라인") || q.includes("sb1") || q.includes("sb2") || q.includes("제한") || q.includes("규격") || q.includes("폭제한") || q.includes("설비")) {
    return chatbotKB.line;
  }
  if (q.includes("주소") || q.includes("위치") || q.includes("지도") || q.includes("좌표") || q.includes("지오") || q.includes("검색") || q.includes("찾기") || q.includes("nominatim")) {
    return chatbotKB.geocode;
  }
  if (q.includes("배송") || q.includes("트럭") || q.includes("시뮬레이션") || q.includes("차량") || q.includes("기사") || q.includes("출발") || q.includes("shipped") || q.includes("pending")) {
    return chatbotKB.delivery;
  }
  if (q.includes("되돌리기") || q.includes("롤백") || q.includes("취소") || q.includes("실수") || q.includes("단계") || q.includes("revert")) {
    return chatbotKB.rollback;
  }
  if (q.includes("스케줄") || q.includes("스케쥴") || q.includes("드래그") || q.includes("순서") || q.includes("리포트") || q.includes("보고서") || q.includes("인쇄") || q.includes("pdf") || q.includes("엑셀") || q.includes("다운로드") || q.includes("csv")) {
    return chatbotKB.report;
  }
  
  if (q.includes("오더") || q.includes("주문")) return chatbotKB.order;
  if (q.includes("작업자") || q.includes("등록자") || q.includes("로깅") || q.includes("로그")) return chatbotKB.order;
  
  return chatbotKB.fallback;
}

// Convert simple markdown-like formatting to HTML
function parseMarkdownToHtml(text) {
  let html = text;
  // Replace bold
  html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  // Replace code tags
  html = html.replace(/`(.*?)`/g, '<code style="background:rgba(255,255,255,0.08);padding:2px 4px;border-radius:4px;font-family:monospace;font-size:0.9em;">$1</code>');
  // Replace newlines with <br>
  html = html.replace(/\n/g, '<br>');
  return html;
}

// Initialize Chatbot UI and event bindings
function initChatbot() {
  const toggleBtn = document.getElementById('chatbot-toggle-btn');
  const panel = document.getElementById('chatbot-panel');
  const closeBtn = document.getElementById('btn-close-chatbot');
  const form = document.getElementById('chatbot-form');
  const input = document.getElementById('chatbot-input');
  const messagesContainer = document.getElementById('chatbot-messages');
  const suggestionsContainer = document.getElementById('chatbot-suggestions');

  if (!toggleBtn || !panel || !messagesContainer) return;

  // Render Welcoming message
  appendBotMessage(chatbotKB.welcome);
  renderSuggestions();

  // Toggle panel open/close
  toggleBtn.addEventListener('click', () => {
    const isActive = panel.classList.contains('active');
    if (isActive) {
      closeChatbot();
    } else {
      openChatbot();
    }
  });

  if (closeBtn) {
    closeBtn.addEventListener('click', closeChatbot);
  }

  // Submit form
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;

    // User message
    appendUserMessage(text);
    input.value = '';

    // Typing effect & response
    showTypingIndicator();

    setTimeout(() => {
      removeTypingIndicator();
      const response = getChatbotResponse(text);
      appendBotMessage(response);
    }, 800);
  });

  function openChatbot() {
    panel.classList.add('active');
    document.getElementById('chatbot-icon-open').style.display = 'none';
    document.getElementById('chatbot-icon-close').style.display = 'block';
    
    // Hide notifications badge
    const badge = toggleBtn.querySelector('.chatbot-badge');
    if (badge) badge.style.display = 'none';
    
    // Scroll to bottom
    setTimeout(() => {
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
    }, 100);
  }

  function closeChatbot() {
    panel.classList.remove('active');
    document.getElementById('chatbot-icon-open').style.display = 'block';
    document.getElementById('chatbot-icon-close').style.display = 'none';
  }

  function appendUserMessage(text) {
    const msgDiv = document.createElement('div');
    msgDiv.className = 'chat-msg user';
    msgDiv.textContent = text;
    messagesContainer.appendChild(msgDiv);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  function appendBotMessage(text) {
    const msgDiv = document.createElement('div');
    msgDiv.className = 'chat-msg bot';
    msgDiv.innerHTML = parseMarkdownToHtml(text);
    messagesContainer.appendChild(msgDiv);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  function showTypingIndicator() {
    const indicator = document.createElement('div');
    indicator.className = 'typing-indicator';
    indicator.id = 'chatbot-typing-indicator';
    indicator.innerHTML = `
      <div class="typing-dot"></div>
      <div class="typing-dot"></div>
      <div class="typing-dot"></div>
    `;
    messagesContainer.appendChild(indicator);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  function removeTypingIndicator() {
    const indicator = document.getElementById('chatbot-typing-indicator');
    if (indicator) {
      indicator.remove();
    }
  }

  function renderSuggestions() {
    if (!suggestionsContainer) return;
    suggestionsContainer.innerHTML = '';
    
    chatbotSuggestions.forEach(s => {
      const chip = document.createElement('div');
      chip.className = 'chatbot-chip';
      chip.textContent = s.text;
      chip.addEventListener('click', () => {
        appendUserMessage(s.text);
        showTypingIndicator();
        
        setTimeout(() => {
          removeTypingIndicator();
          const response = chatbotKB[s.type] || chatbotKB.fallback;
          appendBotMessage(response);
        }, 800);
      });
      suggestionsContainer.appendChild(chip);
    });
  }
}

// ----------------------------------------------------
// Database Backup & Restore Business Logic
// ----------------------------------------------------
function exportDatabase() {
  showToast('데이터베이스 백업을 생성하고 있습니다...', 'info');

  const collections = ['clients', 'orders', 'colors', 'users', 'schedules'];
  const fetchPromises = collections.map(col => db.collection(col).get());

  Promise.all(fetchPromises)
    .then(snapshots => {
      const clientsList = [];
      const ordersList = [];
      const colorsList = [];
      const usersList = [];
      const schedulesList = [];

      snapshots[0].forEach(doc => {
        const data = doc.data();
        // Exclude circular markers or internal objects
        const { marker, ...cleanData } = data;
        clientsList.push(cleanData);
      });

      snapshots[1].forEach(doc => {
        ordersList.push(doc.data());
      });

      snapshots[2].forEach(doc => {
        colorsList.push(doc.data());
      });

      snapshots[3].forEach(doc => {
        usersList.push(doc.data());
      });

      snapshots[4].forEach(doc => {
        schedulesList.push(doc.data());
      });

      const backupObj = {
        appId: "dongho-mes-backup",
        version: "1.0",
        exportedAt: new Date().toISOString(),
        data: {
          clients: clientsList,
          orders: ordersList,
          colors: colorsList,
          users: usersList,
          schedules: schedulesList
        }
      };

      const jsonStr = JSON.stringify(backupObj, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const now = new Date();
      const dateStr = now.getFullYear() + 
        String(now.getMonth() + 1).padStart(2, '0') + 
        String(now.getDate()).padStart(2, '0') + '_' +
        String(now.getHours()).padStart(2, '0') +
        String(now.getMinutes()).padStart(2, '0') +
        String(now.getSeconds()).padStart(2, '0');
      
      a.href = url;
      a.download = `(주)동호산업_MES_백업_${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      showToast('백업 파일이 성공적으로 다운로드되었습니다.', 'success');
    })
    .catch(err => {
      console.error("Backup creation failed:", err);
      showToast('백업 생성에 실패했습니다: ' + err.message, 'danger');
    });
}

async function importDatabase() {
  const fileInput = document.getElementById('input-db-restore-file');
  const file = fileInput.files[0];
  if (!file) {
    showToast('복원할 JSON 파일을 먼저 선택해 주세요.', 'warning');
    return;
  }

  const restoreBtn = document.getElementById('btn-db-restore-upload');
  if (restoreBtn) restoreBtn.disabled = true;

  const reader = new FileReader();
  reader.onload = async function(e) {
    try {
      const backupObj = JSON.parse(e.target.result);
      
      // Validate structure
      if (backupObj.appId !== "dongho-mes-backup" || !backupObj.data) {
        throw new Error('유효한 동호산업 MES 백업 파일이 아닙니다.');
      }
      
      const { clients, orders, colors, users, schedules } = backupObj.data;
      if (!Array.isArray(clients) || !Array.isArray(orders) || !Array.isArray(colors) || !Array.isArray(users) || (schedules !== undefined && !Array.isArray(schedules))) {
        throw new Error('백업 파일 데이터 구조가 올바르지 않습니다.');
      }

      const schedulesList = schedules || [];

      // Final confirmations
      if (!confirm('데이터베이스를 복구하면 현재 등록된 모든 거래처, 오더, 컬러 규격, 가입자 정보 및 생산 스케줄 내역이 삭제되고 파일 내역으로 대체됩니다.\n\n정말로 복구를 진행하시겠습니까?')) {
        if (restoreBtn) restoreBtn.disabled = false;
        return;
      }
      if (!confirm('⚠️ 복구 작업은 되돌릴 수 없습니다. 계속하려면 확인을 누르세요.')) {
        if (restoreBtn) restoreBtn.disabled = false;
        return;
      }

      showToast('데이터베이스 복구 작업을 시작합니다. 브라우저를 닫지 마세요...', 'info');

      const myUid = firebase.auth().currentUser ? firebase.auth().currentUser.uid : (state.currentUser ? state.currentUser.uid : null);
      const ops = [];

      // 1. Gather delete operations for existing documents
      const clientsSnap = await db.collection('clients').get();
      clientsSnap.forEach(doc => ops.push({ type: 'delete', ref: doc.ref }));

      const ordersSnap = await db.collection('orders').get();
      ordersSnap.forEach(doc => ops.push({ type: 'delete', ref: doc.ref }));

      const colorsSnap = await db.collection('colors').get();
      colorsSnap.forEach(doc => ops.push({ type: 'delete', ref: doc.ref }));

      const schedulesSnap = await db.collection('schedules').get();
      schedulesSnap.forEach(doc => ops.push({ type: 'delete', ref: doc.ref }));

      const usersSnap = await db.collection('users').get();
      usersSnap.forEach(doc => {
        // Safe protection: do not delete currently logged in administrator
        if (doc.id !== myUid) {
          ops.push({ type: 'delete', ref: doc.ref });
        }
      });

      // 2. Gather set operations for backup data
      clients.forEach(c => {
        ops.push({ type: 'set', ref: db.collection('clients').doc(c.id), data: c });
      });

      orders.forEach(o => {
        ops.push({ type: 'set', ref: db.collection('orders').doc(o.id), data: o });
      });

      colors.forEach(col => {
        ops.push({ type: 'set', ref: db.collection('colors').doc(col.id), data: col });
      });

      schedulesList.forEach(s => {
        if (s.createdAt && typeof s.createdAt.seconds === 'number') {
          s.createdAt = new firebase.firestore.Timestamp(s.createdAt.seconds, s.createdAt.nanoseconds || 0);
        }
        ops.push({ type: 'set', ref: db.collection('schedules').doc(s.id), data: s });
      });

      let myUserFound = false;
      users.forEach(u => {
        if (u.uid === myUid) {
          myUserFound = true;
          // Force admin role security to prevent lockout
          u.approved = true;
          u.role = 'admin';
        }
        ops.push({ type: 'set', ref: db.collection('users').doc(u.uid), data: u });
      });

      // If logged in user is missing in backup, write current user state to DB
      if (!myUserFound && myUid && state.currentUser) {
        const uData = { ...state.currentUser, approved: true, role: 'admin' };
        ops.push({ type: 'set', ref: db.collection('users').doc(myUid), data: uData });
      }

      // 3. Execute batch operations in chunks of 400
      const chunkSize = 400;
      for (let i = 0; i < ops.length; i += chunkSize) {
        const chunk = ops.slice(i, i + chunkSize);
        const batch = db.batch();
        
        chunk.forEach(op => {
          if (op.type === 'delete') {
            batch.delete(op.ref);
          } else if (op.type === 'set') {
            batch.set(op.ref, op.data);
          }
        });
        
        await batch.commit();
      }

      showToast('데이터베이스 복구가 완벽히 완료되었습니다. 시스템을 리로드합니다.', 'success');
      setTimeout(() => {
        window.location.reload();
      }, 1500);

    } catch (err) {
      console.error("Database restore failed:", err);
      showToast('복구 중 오류가 발생했습니다: ' + err.message, 'danger');
      if (restoreBtn) restoreBtn.disabled = false;
    }
  };

  reader.readAsText(file);
}

// Code 128 Patterns mapping (values 0 to 106)
const CODE128_PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", 
  "122312", "132212", "221213", "221312", "231212", "112232", "122132", 
  "122231", "113222", "123122", "123221", "223211", "221132", "221231", 
  "213212", "223112", "312131", "311222", "321122", "321221", "312212", 
  "322112", "322211", "212123", "212321", "232121", "111323", "131123", 
  "131321", "112313", "132113", "132311", "211313", "231113", "231311", 
  "112133", "112331", "132131", "113123", "113321", "133121", "313121", 
  "211331", "231131", "213113", "213311", "213131", "311123", "311321", 
  "331121", "312113", "312311", "332111", "314111", "221411", "431111", 
  "111224", "111422", "121124", "121421", "141122", "141221", "112214", 
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", 
  "413111", "241112", "134111", "111242", "121142", "121241", "114212", 
  "124112", "124211", "411212", "421112", "421211", "212141", "214121", 
  "412121", "111143", "111341", "131141", "114113", "114311", "411113", 
  "411311", "113141", "114131", "311141", "411131", "211412", "211214", 
  "211232", "2331112"
];

/**
 * Generates a PNG Data URL of a Code 128 (Subset B) barcode.
 * @param {string} text Alphanumeric text to encode.
 * @returns {string} PNG Data URL.
 */
function generateCode128DataURL(text) {
  // Keep standard printable ASCII characters (32 to 127)
  const cleanText = text.replace(/[^\x20-\x7F]/g, '');
  
  // Set start character as Start B (value 104)
  const values = [104];
  
  // Add data character values (ASCII Code - 32)
  for (let i = 0; i < cleanText.length; i++) {
    const code = cleanText.charCodeAt(i);
    values.push(code - 32);
  }
  
  // Calculate modulo 103 checksum
  let checksum = values[0]; // Start code value
  for (let i = 1; i < values.length; i++) {
    checksum += values[i] * i;
  }
  checksum = checksum % 103;
  values.push(checksum);
  
  // Add Stop character (value 106)
  values.push(106);
  
  // Calculate total modules (widths)
  let totalWidth = 0;
  for (let i = 0; i < values.length; i++) {
    const val = values[i];
    const pattern = CODE128_PATTERNS[val];
    for (let j = 0; j < pattern.length; j++) {
      totalWidth += parseInt(pattern[j], 10);
    }
  }
  
  // Draw barcode on high-density canvas
  const unitWidth = 2; // module width in pixels
  const canvasWidth = totalWidth * unitWidth;
  
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = 50;
  const ctx = canvas.getContext('2d');
  
  // Background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasWidth, 50);
  
  // Draw alternating bars
  ctx.fillStyle = '#000000';
  let x = 0;
  for (let i = 0; i < values.length; i++) {
    const val = values[i];
    const pattern = CODE128_PATTERNS[val];
    for (let j = 0; j < pattern.length; j++) {
      const isBar = (j % 2 === 0);
      const w = parseInt(pattern[j], 10) * unitWidth;
      if (isBar) {
        ctx.fillRect(x, 0, w, 50);
      }
      x += w;
    }
  }
  
  return canvas.toDataURL('image/png');
}

// Active state for current order being printed
let activeLabelOrder = null;

function openOrderLabelModal() {
  const labelModal = document.getElementById('order-label-modal');
  if (!labelModal) return;

  const orderId = state.selectedOrderId;
  const order = state.orders.find(o => o.id === orderId);
  if (!order) {
    showToast('오더 정보를 찾을 수 없습니다.', 'error');
    return;
  }

  activeLabelOrder = order;

  // 1. Set defaults in Configuration Panel
  // Lot No: DH-YYMMDD-LINE-INDEX (YYMMDD from order date, line like SB1/SB2, order id index)
  let datePart = '260608';
  if (order.date) {
    const dateClean = order.date.replace(/[^0-9]/g, ''); // e.g. 2026-06-08 -> 20260608
    if (dateClean.length >= 8) {
      datePart = dateClean.substring(2, 8); // YYMMDD
    } else if (dateClean.length === 6) {
      datePart = dateClean;
    }
  }
  const linePart = order.productionLine === 'SB1라인' ? 'SB1' : 'SB2';
  const orderNumPart = order.id.split('-').pop() || '001';
  const defaultLotNo = `DH-${datePart}-${linePart}-${orderNumPart}`;

  document.getElementById('label-input-lot-no').value = defaultLotNo;
  
  // Barcode: Default to Lot No
  document.getElementById('label-input-barcode').value = defaultLotNo;

  // Grade: Default to A
  document.getElementById('label-input-grade').value = 'A';

  // Copies: Default to order.fabricQty (number of rolls)
  const defaultCopies = parseInt(order.fabricQty, 10) || 1;
  document.getElementById('label-input-copies').value = defaultCopies;

  // Weight: Default to order.fabricWeight
  const defaultWeight = parseFloat(order.fabricWeight) || 0.0;
  document.getElementById('label-input-weight').value = defaultWeight;

  // 2. Render initial previews
  renderLabelPages();
  
  labelModal.classList.add('active');
  
  // Re-enable Lucide icons inside modal if needed
  lucide.createIcons();
}

function closeOrderLabelModal() {
  const labelModal = document.getElementById('order-label-modal');
  if (labelModal) {
    labelModal.classList.remove('active');
  }
  activeLabelOrder = null;
}

function renderLabelPages() {
  const container = document.getElementById('label-pages-container');
  if (!container || !activeLabelOrder) return;

  const lotNo = document.getElementById('label-input-lot-no').value.trim() || '-';
  const barcodeVal = document.getElementById('label-input-barcode').value.trim();
  const gradeVal = document.getElementById('label-input-grade').value.trim() || 'A';
  const copiesVal = parseInt(document.getElementById('label-input-copies').value, 10) || 1;
  const weightVal = parseFloat(document.getElementById('label-input-weight').value) || 0.0;

  const clientName = activeLabelOrder.clientName || '';
  const hasDongho = clientName.includes('동호');

  // Update button label text
  const pdfBtnText = document.getElementById('btn-download-label-pdf-text');
  if (pdfBtnText) {
    pdfBtnText.textContent = `라벨 PDF 다운로드 (${copiesVal}장 출력)`;
  }

  // Determine Orientation
  // If productName contains '농업용 부직포', then it is Landscape. Otherwise, Portrait.
  const isAgricultural = activeLabelOrder.productName.includes('농업용') || 
                         (activeLabelOrder.productCode && activeLabelOrder.productCode.includes('농업용'));

  let pagesHtml = '';

  for (let pageIdx = 0; pageIdx < copiesVal; pageIdx++) {
    const pageLotNo = `${lotNo}-${String(pageIdx + 1).padStart(2, '0')}`;
    const pageBarcodeVal = barcodeVal || pageLotNo;
    const pageBarcodeDataURL = generateCode128DataURL(pageBarcodeVal);
    
    if (isAgricultural) {
      // Landscape Layout
      pagesHtml += `
        <div class="label-page-landscape">
          <div class="label-border-landscape">
            <!-- Header -->
            <div class="label-header-landscape-container">
              ${hasDongho ? '<img src="farmer_pig_logo.png" class="label-header-pig-logo" alt="Pig Farmer">' : '<div style="width: 48px; height: 48px;"></div>'}
              <h2 class="label-header-landscape-title">농업용 이중 부직포</h2>
              <div class="label-header-right-box">
                <span class="kona-sub" style="${hasDongho ? 'font-size: 1.3rem;' : (clientName.length > 8 ? 'font-size: 0.95rem;' : 'font-size: 1.15rem;')}">${hasDongho ? 'KONA' : clientName}</span><br>
                <span class="company-sub">(주)동호산업</span>
              </div>
            </div>
            
            <!-- Grid Table -->
            <table class="label-table-landscape" style="table-layout: fixed;">
              <colgroup>
                <col style="width: 12.5%;">
                <col style="width: 12.5%;">
                <col style="width: 12.5%;">
                <col style="width: 12.5%;">
                <col style="width: 12.5%;">
                <col style="width: 12.5%;">
                <col style="width: 12.5%;">
                <col style="width: 12.5%;">
              </colgroup>
              <tr>
                <td class="lbl-cell" colspan="2">제품코드</td>
                <td class="val-cell-large" colspan="3">${activeLabelOrder.productCode || '농업용 부직포'}</td>
                <td class="lbl-cell" colspan="1">색 상</td>
                <td class="val-cell" colspan="2">${getColorCode(activeLabelOrder.fabricColor) || activeLabelOrder.fabricColor || '-'}</td>
              </tr>
              <tr>
                <td class="lbl-cell">단위중량</td>
                <td class="val-cell">${activeLabelOrder.fabricGsm || '-'} <span style="font-size: 0.65rem;">g/m²</span></td>
                <td class="lbl-cell">폭</td>
                <td class="val-cell">${activeLabelOrder.fabricWidth || '-'} <span style="font-size: 0.65rem;">mm</span></td>
                <td class="lbl-cell">롤장</td>
                <td class="val-cell">${activeLabelOrder.fabricLength || '-'} <span style="font-size: 0.65rem;">M</span></td>
                <td class="lbl-cell">권량</td>
                <td class="val-cell">${weightVal.toFixed(1)} <span style="font-size: 0.65rem;">Kg</span></td>
              </tr>
              <tr>
                <td class="lbl-cell" colspan="2">Lot No</td>
                <td class="val-cell" colspan="2" style="font-size: 0.82rem; text-align: left; padding-left: 8px;">${pageLotNo}</td>
                <td class="lbl-cell" colspan="1">바코드</td>
                <td colspan="3" style="padding: 2px;">
                  <div class="label-barcode-svg-container">
                    <img src="${pageBarcodeDataURL}" style="width: 100%; height: 100%; display: block; image-rendering: pixelated; image-rendering: crisp-edges;" />
                  </div>
                  <div class="label-barcode-text" style="font-size: 0.55rem; letter-spacing: 1px; margin-top: 0;">${pageBarcodeVal}</div>
                </td>
              </tr>
            </table>
            
            <!-- Caution warning box -->
            <div class="label-warning-box">
              본 제품에 <span class="red-warn">"황,염소"</span> 성분이 함유된 화학제품<span class="red-warn">(농약 등)</span>이 접촉되면<br>
              <span class="red-warn">"제품의 수명이 단축"</span> 되거나 <span class="red-warn">"농작물에 손상"</span>이 될 수 있습니다.
            </div>
            
            <!-- Footer -->
            <div class="label-footer-landscape">
              <span>DB 손해보험 2억원 생산물 책임보험가입</span>
              <span>MADE IN KOREA</span>
            </div>
          </div>
        </div>
      `;
    } else {
      // Portrait Layout
      pagesHtml += `
        <div class="label-page-portrait">
          <div class="label-border-portrait">
            <!-- Header -->
            <h1 class="label-header-kona" style="${hasDongho ? 'font-size: 2.5rem;' : (clientName.length > 8 ? 'font-size: 1.6rem;' : 'font-size: 2.1rem;')}">${hasDongho ? 'KONA' : clientName}</h1>
            
            <!-- Grid Table -->
            <div class="label-table-portrait">
              <table>
                <tr>
                  <td class="lbl-col">품 명</td>
                  <td class="val-col" style="vertical-align: middle; padding: 4px 8px;">
                    <div style="font-size: 0.8rem; line-height: 1.3; word-break: break-all; white-space: normal; color: #000;">
                      ${activeLabelOrder.productName || '-'}
                    </div>
                  </td>
                </tr>
                <tr>
                  <td class="lbl-col">단 위<br>중 량</td>
                  <td class="val-col">
                    <span>${activeLabelOrder.fabricGsm || '-'}</span>
                    <span class="unit">g/m²</span>
                  </td>
                </tr>
                <tr>
                  <td class="lbl-col">규 격<br>(폭x길이)</td>
                  <td class="val-col">
                    <span>${activeLabelOrder.fabricWidth || '-'} mm X ${activeLabelOrder.fabricLength || '-'}</span>
                    <span class="unit">M</span>
                  </td>
                </tr>
                <tr>
                  <td class="lbl-col">무 게</td>
                  <td class="val-col">
                    <span>${weightVal.toFixed(1)}</span>
                    <span class="unit">kg</span>
                  </td>
                </tr>
                <tr>
                  <td class="lbl-col">Lot No</td>
                  <td class="val-col" style="font-size: 0.85rem;">${pageLotNo}</td>
                </tr>
                <tr>
                  <td class="lbl-col">바 코 드</td>
                  <td class="val-col" style="padding: 4px;">
                    <div class="label-barcode-svg-container" style="height: 32px;">
                      <img src="${pageBarcodeDataURL}" style="width: 100%; height: 100%; display: block; image-rendering: pixelated; image-rendering: crisp-edges;" />
                    </div>
                    <div class="label-barcode-text" style="font-size: 0.6rem; letter-spacing: 2px;">${pageBarcodeVal}</div>
                  </td>
                </tr>
              </table>
            </div>
            
            <!-- Footer -->
            <div class="label-footer-portrait">
              <div class="label-footer-portrait-row">
                <span>ISO 9001, ISO 14001 인증업체</span>
                <span>MADE IN KOREA</span>
              </div>
              <div style="margin-top: 2px;">DB 손해보험 2억원 생산물 책임보험가입</div>
            </div>
          </div>
        </div>
      `;
    }
  }

  container.innerHTML = pagesHtml;
}

function downloadOrderLabelPdf() {
  const container = document.getElementById('label-pages-container');
  if (!container || !activeLabelOrder) return;

  // 1. Remove active focus to clear caret cursor
  if (document.activeElement) {
    document.activeElement.blur();
  }

  // 2. Add loading state or feedback
  const pdfBtn = document.getElementById('btn-download-label-pdf');
  let originalHtml = '';
  if (pdfBtn) {
    originalHtml = pdfBtn.innerHTML;
    pdfBtn.disabled = true;
    pdfBtn.innerHTML = `<i data-lucide="loader-2" class="animate-spin" style="width:16px; height:16px;"></i><span>PDF 생성 중...</span>`;
    lucide.createIcons();
  }

  // 3. Temporarily add printing-label class to document.body and container to apply layout
  document.body.classList.add('printing-label');
  container.classList.add('printing-label');

  // 4. Configure html2pdf options
  const lotNo = document.getElementById('label-input-lot-no').value.trim() || 'Lot';
  
  // Format today's date as YYYY-MM-DD
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');
  const dateStr = `${yyyy}-${mm}-${dd}`;

  // Determine orientation and custom format
  const isAgricultural = activeLabelOrder.productName.includes('농업용') || 
                         (activeLabelOrder.productCode && activeLabelOrder.productCode.includes('농업용'));
  
  // Format is [width, height] in mm
  // Landscape is 100mm x 135.5mm (after rotation), Portrait is 103mm x 135.5mm
  const format = isAgricultural ? [100, 135.5] : [103, 135.5];
  const orientation = 'portrait';

  const opt = {
    margin:       0, // Zero margin for label rolls to cover completely
    filename:     `라벨_${lotNo}_${dateStr}.pdf`,
    image:        { type: 'png' },
    html2canvas:  { 
      scale: 3.5, // High resolution for barcodes and text
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
      ignoreElements: (el) => el.classList.contains('no-print')
    },
    jsPDF:        { unit: 'mm', format: format, orientation: orientation },
    pagebreak:    { mode: [] }
  };

  const labelPages = Array.from(container.children);

  if (isAgricultural) {
    // Agricultural labels: render each page individually, rotate 90° CW, add to PDF one page at a time
    // This prevents html2pdf from stacking all labels into one giant canvas causing overlap
    
    // Use html2canvas directly for each label page, then build PDF manually
    const html2canvasOpts = {
      scale: 3.5,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
      ignoreElements: (el) => el.classList.contains('no-print')
    };

    (async function() {
      try {
        // PDF page size: 103mm x 135.5mm portrait (after rotation, landscape content fits portrait paper)
        const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
        const pdf = new JsPDF({ unit: 'mm', format: format, orientation: orientation });
        
        for (let i = 0; i < labelPages.length; i++) {
          const page = labelPages[i];
          
          // Render this single label to canvas
          const origCanvas = await html2canvas(page, html2canvasOpts);
          
          // Rotate 90° clockwise: swap width/height
          const rotCanvas = document.createElement('canvas');
          rotCanvas.width = origCanvas.height;
          rotCanvas.height = origCanvas.width;
          const rotCtx = rotCanvas.getContext('2d');
          
          rotCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
          rotCtx.rotate(90 * Math.PI / 180);
          rotCtx.drawImage(origCanvas, -origCanvas.width / 2, -origCanvas.height / 2);
          
          // Add rotated canvas as image to PDF page
          const imgData = rotCanvas.toDataURL('image/png');
          
          if (i > 0) {
            pdf.addPage(format, orientation);
          }
          
          // Fill entire page with the rotated label image
          pdf.addImage(imgData, 'PNG', 0, 0, format[0], format[1]);
        }
        
        // Save the PDF
        pdf.save(opt.filename);
        
        // Success cleanup
        document.body.classList.remove('printing-label');
        container.classList.remove('printing-label');
        if (pdfBtn) {
          pdfBtn.disabled = false;
          pdfBtn.innerHTML = originalHtml;
          lucide.createIcons();
        }
      } catch (err) {
        console.error('Label PDF Generation Error:', err);
        document.body.classList.remove('printing-label');
        container.classList.remove('printing-label');
        if (pdfBtn) {
          pdfBtn.disabled = false;
          pdfBtn.innerHTML = originalHtml;
          lucide.createIcons();
        }
        alert('라벨 PDF 생성 중 오류가 발생했습니다.');
      }
    })();
  } else {
    // Non-agricultural (Portrait) labels: render each page individually with html2canvas + jsPDF
    const html2canvasOpts = {
      scale: 3.5,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
      ignoreElements: (el) => el.classList.contains('no-print')
    };

    (async function() {
      try {
        const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
        const pdf = new JsPDF({ unit: 'mm', format: format, orientation: orientation });

        for (let i = 0; i < labelPages.length; i++) {
          const page = labelPages[i];
          const canvas = await html2canvas(page, html2canvasOpts);
          const imgData = canvas.toDataURL('image/png');

          if (i > 0) {
            pdf.addPage(format, orientation);
          }
          pdf.addImage(imgData, 'PNG', 0, 0, format[0], format[1]);
        }

        pdf.save(opt.filename);

        document.body.classList.remove('printing-label');
        container.classList.remove('printing-label');
        if (pdfBtn) {
          pdfBtn.disabled = false;
          pdfBtn.innerHTML = originalHtml;
          lucide.createIcons();
        }
      } catch (err) {
        console.error('Label PDF Generation Error:', err);
        document.body.classList.remove('printing-label');
        container.classList.remove('printing-label');
        if (pdfBtn) {
          pdfBtn.disabled = false;
          pdfBtn.innerHTML = originalHtml;
          lucide.createIcons();
        }
        alert('라벨 PDF 생성 중 오류가 발생했습니다.');
      }
    })();
  }
}

// Bind button clicks and input changes
document.getElementById('btn-print-label').addEventListener('click', openOrderLabelModal);
document.getElementById('btn-close-label').addEventListener('click', closeOrderLabelModal);
document.getElementById('btn-close-label-footer').addEventListener('click', closeOrderLabelModal);

const downloadLabelPdfBtn = document.getElementById('btn-download-label-pdf');
if (downloadLabelPdfBtn) {
  downloadLabelPdfBtn.addEventListener('click', downloadOrderLabelPdf);
}

// Realtime sync config inputs to previews
const configInputs = [
  'label-input-lot-no',
  'label-input-barcode',
  'label-input-grade',
  'label-input-copies',
  'label-input-weight'
];

configInputs.forEach(id => {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener('input', renderLabelPages);
    el.addEventListener('change', renderLabelPages);
  }
});




