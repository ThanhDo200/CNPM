import { icon } from "/shared/ui/icons.js";
import { SCENARIOS, sandboxRuntime } from "/admin-web/src/context/sandbox.context.js";

export function renderSandbox(state) {
  const cfg = sandboxRuntime.spawnConfig;
  const sourceHubOptions = `<option value="auto" ${cfg.sourceHubId === "auto" ? "selected" : ""}>Tự động chọn Hub gần nhất</option>`
    + state.hubs.map((h) => `<option value="${escapeHtml(h.id)}" ${cfg.sourceHubId === h.id ? "selected" : ""}>${escapeHtml(h.name)}</option>`).join("");

  const targetHubOptions = `<option value="auto" ${cfg.targetHubId === "auto" ? "selected" : ""}>Tự động phân bổ Hub</option>`
    + state.hubs.map((h) => `<option value="${escapeHtml(h.id)}" ${cfg.targetHubId === h.id ? "selected" : ""}>${escapeHtml(h.name)}</option>`).join("");

  const isSharedRental = cfg.kind === "rental" || cfg.kind === "shared_bike" || cfg.kind === "pedestrian";
  const isCharging = cfg.kind === "charging";
  const isParking = cfg.kind === "parking" || cfg.kind === "private_ev";

  return `
    <section class="sandbox-banner">
      <div class="sandbox-banner-icon">${icon("flask")}</div>
      <div>
        <span class="sandbox-label">MÔI TRƯỜNG MÔ PHỎNG THỜI GIAN THỰC</span>
        <h2>What-If Sandbox · Điều hành &amp; Thử nghiệm Kịch bản</h2>
        <p>Tạo hàng loạt tài khoản và phương tiện giả lập, kéo thả vùng bán kính trên bản đồ, gán sự cố pin yếu/hỏng xe trực tiếp và theo dõi biến động tải theo thời gian thực.</p>
      </div>
      <div class="d-flex align-items-center gap-2 flex-wrap">
        <button type="button" class="button ${sandboxRuntime.running ? "button-outline" : "button-primary"}" data-action="sim-toggle-play">
          ${sandboxRuntime.running ? "⏸ Tạm dừng" : (sandboxRuntime.entities.length ? "▶ Tiếp tục chạy" : "▶ Bắt đầu chạy")}
        </button>
        <div class="sim-speed-group" role="group" aria-label="Tốc độ mô phỏng">
          <span class="sim-speed-label">Tốc độ</span>
          ${[1, 2, 4, 8].map((spd) => `
            <button type="button" class="sim-speed-btn ${sandboxRuntime.speedMultiplier === spd ? "active" : ""}" data-action="sim-speed" data-speed="${spd}">
              ${spd}x
            </button>
          `).join("")}
        </div>
        <button type="button" class="button button-outline" data-action="sim-reset">
          Làm mới Sandbox
        </button>
      </div>
    </section>

    <section class="panel-card mt-3">
      <div class="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-2">
        <div>
          <span class="eyebrow">KỊCH BẢN MẪU CHẠY TRỰC QUAN</span>
          <h3 class="h6 fw-bold mb-0">Chọn kịch bản để nạp sẵn đội xe và tài khoản giả lập lên bản đồ</h3>
        </div>
        <span class="sandbox-badge" style="background:#eff2f7;color:#3c50e0;border-color:#cbd5e1"><i></i> Dữ liệu tách biệt hoàn toàn với hệ thống thật</span>
      </div>
      <div class="sim-scenario-bar">
        ${SCENARIOS.map((item) => `
          <button type="button" class="scenario-option ${sandboxRuntime.selectedScenarioId === item.id ? "scenario-selected" : ""}" data-action="scenario" data-id="${item.id}">
            <span class="scenario-icon">${icon(item.icon)}</span>
            <span>
              <b>${escapeHtml(item.title)}</b>
              <small>${escapeHtml(item.description)}</small>
            </span>
          </button>
        `).join("")}
      </div>
    </section>

    <div id="sandbox-live-stats" class="sim-stats-grid mt-3"></div>

    <div class="sim-workspace-grid mt-3">
      <!-- CỘT TRÁI: TẠO CỤM FAKE_ACCOUNT, KÉO THẢ & CAN THIỆP HẠ TẦNG -->
      <div class="sim-left-column">
        <section class="panel-card">
          <div class="panel-heading">
            <div>
              <p class="eyebrow">TẠO ĐỐI TƯỢNG HÀNG LOẠT</p>
              <h2>Cấu hình &amp; Kéo thả vùng bán kính</h2>
            </div>
          </div>

          <div class="sim-form-grid">
            <label class="full-width">Loại nhu cầu mô phỏng
              <select id="sim-spawn-kind">
                <option value="rental" ${isSharedRental ? "selected" : ""}>Nhu cầu thuê xe dùng chung (Mượn tại Hub nguồn → Trả tại Hub đích)</option>
                <option value="parking" ${isParking ? "selected" : ""}>Nhu cầu cần chỗ đỗ (Đi xe cá nhân đến gửi tại Hub đích)</option>
                <option value="charging" ${isCharging ? "selected" : ""}>Nhu cầu cần chỗ sạc (Đến Hub cắm sạc trụ thông minh)</option>
              </select>
            </label>
            <div id="sim-source-hub-wrapper" class="full-width" style="${isParking || isCharging ? "display:none;" : ""}">
              <label class="full-width">Hub lấy xe (Hub nguồn)
                <select id="sim-spawn-source">${sourceHubOptions}</select>
              </label>
            </div>
            <label class="full-width" id="sim-target-hub-wrapper">
              <span id="sim-target-hub-title">${isCharging ? "Hub đến cắm sạc" : isParking ? "Hub đích gửi xe cá nhân" : "Hub đích (Trả xe dùng chung)"}</span>
              <select id="sim-spawn-target">${targetHubOptions}</select>
            </label>
            <label>Số lượng tài khoản giả lập
              <input type="number" id="sim-spawn-count" min="1" max="50" value="${cfg.count}" />
            </label>
            <label>Bán kính phân bố: <b id="sim-spawn-radius-label">${cfg.radiusMeters}m</b>
              <input type="range" id="sim-spawn-radius" min="80" max="1000" step="20" value="${cfg.radiusMeters}" />
            </label>
            <label>Mức pin tối thiểu (%)
              <input type="number" id="sim-spawn-bat-min" min="0" max="100" value="${cfg.batteryMin}" />
            </label>
            <label>Mức pin tối đa (%)
              <input type="number" id="sim-spawn-bat-max" min="0" max="100" value="${cfg.batteryMax}" />
            </label>
            <label>Điểm uy tín tối thiểu (0–100)
              <input type="number" id="sim-spawn-trust-min" min="0" max="100" value="${cfg.trustMin ?? 80}" />
            </label>
            <label>Điểm uy tín tối đa (0–100)
              <input type="number" id="sim-spawn-trust-max" min="0" max="100" value="${cfg.trustMax ?? 100}" />
            </label>
            <label class="full-width">Tình trạng gán sẵn
              <select id="sim-spawn-condition">
                <option value="moving" ${cfg.initialCondition === "moving" ? "selected" : ""}>Di chuyển bình thường</option>
                <option value="broken_midroute" ${cfg.initialCondition === "broken_midroute" ? "selected" : ""}>Gán Hỏng giữa đường (Chờ thu hồi)</option>
                <option value="broken" ${cfg.initialCondition === "broken" ? "selected" : ""}>Gán Hỏng về Hub (Khóa ô khẩn cấp)</option>
                <option value="out_of_battery" ${cfg.initialCondition === "out_of_battery" ? "selected" : ""}>Gán Cạn pin giữa đường (0% · Chờ thu hồi)</option>
                <option value="low_battery" ${cfg.initialCondition === "low_battery" ? "selected" : ""}>Gán Pin yếu (&lt;20%)</option>
                <option value="mixed_incidents" ${cfg.initialCondition === "mixed_incidents" ? "selected" : ""}>Hỗn hợp (Bình thường + Hỏng giữa đường + Pin yếu)</option>
              </select>
            </label>
          </div>

          <div class="sim-drag-token" draggable="true" id="sim-draggable-spawner">
            <div class="sim-drag-token-icon">${icon("pin")}</div>
            <div>
              <b>Kéo thẻ này thả vào vị trí bất kỳ trên Bản đồ</b>
              <small>Hoặc nhấn giữ &amp; kéo chuột trực tiếp trên bản đồ để quét vòng tròn bán kính phân bố ngẫu nhiên các tài khoản giả lập.</small>
            </div>
          </div>

          <div class="d-flex gap-2 flex-wrap mt-2">
            <button type="button" class="button ${sandboxRuntime.drawMode ? "button-primary" : "button-outline"} flex-fill" data-action="sim-toggle-draw-mode">
              ${sandboxRuntime.drawMode ? "✓ Đang bật: Quét kéo vòng tròn trên bản đồ" : "Chế độ: Kéo di chuyển bản đồ"}
            </button>
          </div>
        </section>

        <section class="panel-card mt-3">
          <div class="panel-heading">
            <div>
              <p class="eyebrow">CAN THIỆP ĐỘT XUẤT ĐANG CHẠY</p>
              <h2>Tạo sự cố hàng loạt</h2>
            </div>
          </div>
          <div class="sim-chaos-grid">
            <button type="button" class="button button-outline" data-action="sim-chaos" data-chaos="batch-breakdown-midroute">🔧 Tạo 3 xe hỏng giữa đường (Chờ thu hồi)</button>
            <button type="button" class="button button-outline" data-action="sim-chaos" data-chaos="batch-breakdown-hub">🚨 Tạo 2 xe hỏng về Hub (Khóa ô)</button>
            <button type="button" class="button button-outline" data-action="sim-chaos" data-chaos="batch-out-of-battery">🪫 Cho 3 xe cạn pin về 0% (Chờ thu hồi)</button>
            <button type="button" class="button button-outline" data-action="sim-chaos" data-chaos="batch-low-battery">⚡ Gán pin yếu (&lt;20%) cho 50% xe</button>
            <button type="button" class="button button-outline" data-action="sim-chaos" data-chaos="batch-charger-fault">🔌 Giảm 1 trụ sạc tại tất cả Hub</button>
            <button type="button" class="button button-soft" style="grid-column: 1 / -1" data-action="sim-chaos" data-chaos="batch-restore-all">✓ Khôi phục toàn bộ phương tiện</button>
          </div>
        </section>

        <section class="panel-card mt-3">
          <div class="panel-heading">
            <div>
              <p class="eyebrow">TRẠNG THÁI &amp; TÙY CHỈNH HUB</p>
              <h2>Tải các Mobility Hub trong Sandbox</h2>
            </div>
          </div>
          <div id="sandbox-hubs-live" class="sim-hubs-stack"></div>
        </section>
      </div>

      <!-- CỘT PHẢI: BẢN ĐỒ REAL-TIME, KHUYẾN NGHỊ & TÙY CHỈNH TỪNG ĐỐI TƯỢNG -->
      <div class="sim-right-column">
        <section class="panel-card">
          <div class="panel-heading">
            <div>
              <p class="eyebrow">BẢN ĐỒ MÔ PHỎNG TRỰC QUAN</p>
              <h2>Kéo thả vùng bán kính &amp; Theo dõi di chuyển thời gian thực</h2>
            </div>
            <div class="sim-map-legend">
              <span><i class="sim-leg-blue"></i> Đang di chuyển</span>
              <span><i class="sim-leg-dispatch"></i> Điều phối ảo</span>
              <span><i class="sim-leg-amber"></i> Pin yếu (&lt;20%)</span>
              <span><i class="sim-leg-red"></i> Hỏng xe / 0% pin</span>
            </div>
          </div>
          <div id="sandbox-leaflet-map" class="road-map-canvas sim-map-canvas" data-sandbox-map role="application" aria-label="Bản đồ Sandbox mô phỏng thời gian thực"></div>
          <p class="road-map-attribution mt-2 mb-0">
            Mẹo: Nhấn giữ chuột và kéo trên bản đồ để tạo vùng tròn có bán kính tùy ý; khi thả chuột, hệ thống sẽ phân bố ngẫu nhiên các tài khoản giả lập vào vùng tròn đó. Nhấn vào từng xe trên bản đồ để tùy chỉnh thông số riêng.
          </p>
        </section>

        <section id="sandbox-recommendation-box" class="panel-card mt-3 sim-rec-banner"></section>

        <div class="sim-bottom-split mt-3">
          <section class="panel-card">
            <div class="panel-heading">
              <div>
                <p class="eyebrow">TÙY CHỈNH TỪNG TÀI KHOẢN GIẢ LẬP</p>
                <h2>Chi tiết &amp; Danh sách đối tượng</h2>
              </div>
            </div>
            <div id="sandbox-entity-inspector" class="sim-inspector-box mb-3"></div>
            <div id="sandbox-entity-list" class="sim-entity-list"></div>
          </section>

          <section class="panel-card">
            <div class="panel-heading">
              <div>
                <p class="eyebrow">NHẬT KÝ MÔ PHỎNG</p>
                <h2>Sự kiện thời gian thực</h2>
              </div>
            </div>
            <div id="sandbox-event-logs" class="sim-log-list"></div>
          </section>
        </div>
      </div>
    </div>
  `;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}
