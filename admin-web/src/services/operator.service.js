import { state, saveState, showToast } from "/shared/services/state.service.js";
import {
  approveOperatorDispatch,
  completeOperatorDispatch,
  createOperatorDispatch,
  divertOperatorVehicleCharging,
  rejectOperatorDispatch,
  reportOperatorVehicleBreakdown,
  updateOperatorIncident,
} from "/shared/services/business.client.js";
import { fetchHubs } from "/shared/services/location.service.js";
import {
  adjustSandboxHub,
  ensureSimulationLoop,
  loadPresetScenarioIntoSandbox,
  resetSandboxToCleanState,
  sandboxRuntime,
  syncSandboxLayersAndDOM,
  triggerBatchChaos,
  updateSandboxEntity,
  executeSandboxDispatch,
} from "/admin-web/src/context/sandbox.context.js";

export async function handleOperatorAction(action, data, { render, setPage, refresh }) {
  const { id, delta } = data;
  if (action === "resolve-incident") {
    await updateOperatorIncident(id, "resolved");
    await Promise.all([refresh(), fetchHubs().then((hubs) => { state.hubs = hubs; })]);
    render();
    showToast("Đã hoàn tất sửa chữa, khôi phục trạng thái xe và cập nhật sự cố.");
  } else if (action === "incident-progress") {
    await updateOperatorIncident(id, "in-progress");
    await refresh();
    showToast("Đã điều phối kỹ thuật viên · Sự cố chuyển sang trạng thái đang xử lý.");
  } else if (action === "incident-detail") {
    const incident = state.incidents.find((item) => item.id === id);
    if (incident) showToast(`${incident.code || incident.id} · ${incident.location}`, "info");
  } else if (action === "operator-vehicle-breakdown") {
    await reportOperatorVehicleBreakdown(id, "midroute", "Operator ghi nhận sự cố hỏng xe giữa đường");
    await Promise.all([refresh(), fetchHubs().then((hubs) => { state.hubs = hubs; })]);
    render();
    showToast(`Đã ghi nhận xe ${id} hỏng giữa đường, giải phóng chỗ đỗ Hub đích và cập nhật điều phối.`, "warning");
  } else if (action === "operator-divert-charge") {
    const res = await divertOperatorVehicleCharging(id);
    await Promise.all([refresh(), fetchHubs().then((hubs) => { state.hubs = hubs; })]);
    render();
    showToast(res?.message || `Đã chuyển hướng xe ${id} về trạm sạc gần nhất.`);
  } else if (action === "propose-dispatch") {
    const quantity = Number.parseInt(document.getElementById("quantity-value")?.textContent || "1", 10) || 1;
    const sourceHubId = document.getElementById("dispatch-source")?.value;
    const destinationHubId = document.getElementById("dispatch-destination")?.value;
    const hubs = await fetchHubs();
    if (!hubs.some((hub) => hub.id === sourceHubId) || !hubs.some((hub) => hub.id === destinationHubId)) {
      throw new Error("Không tìm thấy Hub nguồn hoặc Hub đích.");
    }
    const sourceHub = hubs.find((hub) => hub.id === sourceHubId);
    const destHub = hubs.find((hub) => hub.id === destinationHubId);
    const sourceAvail = sourceHub.dispatchBikes ?? sourceHub.bikes;
    if (quantity > sourceAvail) throw new Error(`Hub nguồn chỉ còn ${sourceAvail} xe khả dụng để điều phối.`);
    if (quantity > destHub.parking) throw new Error(`Hub đích chỉ còn ${destHub.parking} ô đỗ trống.`);
    const result = (await createOperatorDispatch(sourceHubId, destinationHubId, quantity, false)).dispatch;
    state.dispatchDraft = false;
    state.dispatchQuantity = undefined;
    state.hubs = await fetchHubs();
    await refresh();
    showToast(`Đã lưu đề xuất điều phối ${result.code} (${result.quantity} xe).`);
  } else if (action === "approve-dispatch") {
    const pending = !state.dispatchDraft && state.dispatches.find((dispatch) => dispatch.status === "proposed");
    let result;
    if (pending) {
      result = (await approveOperatorDispatch(id || pending.id)).dispatch;
    } else {
      const quantity = Number.parseInt(document.getElementById("quantity-value")?.textContent || "1", 10) || 1;
      const hubs = await fetchHubs();
      const sourceHubId = document.getElementById("dispatch-source")?.value;
      const destinationHubId = document.getElementById("dispatch-destination")?.value;
      if (!hubs.some((hub) => hub.id === sourceHubId) || !hubs.some((hub) => hub.id === destinationHubId)) {
        throw new Error("Không tìm thấy Hub nguồn hoặc Hub đích.");
      }
      const sourceHub = hubs.find((hub) => hub.id === sourceHubId);
      const destHub = hubs.find((hub) => hub.id === destinationHubId);
      const sourceAvail = sourceHub.dispatchBikes ?? sourceHub.bikes;
      if (quantity > sourceAvail) throw new Error(`Hub nguồn chỉ còn ${sourceAvail} xe khả dụng để điều phối.`);
      if (quantity > destHub.parking) throw new Error(`Hub đích chỉ còn ${destHub.parking} ô đỗ trống.`);
      result = (await createOperatorDispatch(sourceHubId, destinationHubId, quantity, true)).dispatch;
    }
    state.dispatchDraft = false;
    state.dispatchQuantity = undefined;
    state.dispatches = [result, ...state.dispatches.filter((dispatch) => dispatch.id !== result.id)];
    state.hubs = await fetchHubs();
    await refresh();
    showToast(`Lệnh ${result.code} đã khóa ${result.assignedCount} xe tại nguồn và giữ chỗ tại Hub đích.`);
  } else if (action === "reject-dispatch") {
    await rejectOperatorDispatch(id, "Operator từ chối đề xuất điều phối");
    state.dispatchDraft = true;
    await refresh();
    showToast("Đã từ chối đề xuất điều phối.");
  } else if (action === "complete-dispatch") {
    state.dispatchDraft = false;
    await completeOperatorDispatch(id);
    await Promise.all([refresh(), fetchHubs().then((hubs) => { state.hubs = hubs; })]);
    render();
    showToast("Xe đã được ghi nhận đến Hub đích và giải phóng khóa điều chuyển.");
  } else if (action === "new-dispatch") {
    state.dispatchDraft = true;
    state.dispatchQuantity = undefined;
    render();
  } else if (action === "scenario") {
    state.selectedScenario = id;
    sandboxRuntime.selectedScenarioId = id;
    await loadPresetScenarioIntoSandbox(id, state.hubs);
    saveState();
    render();
    showToast("Đã nạp kịch bản và khởi chạy các đối tượng giả lập trên bản đồ.");
  } else if (action === "sim-toggle-play") {
    sandboxRuntime.running = !sandboxRuntime.running;
    if (sandboxRuntime.running) {
      ensureSimulationLoop();
    }
    const btn = document.querySelector('[data-action="sim-toggle-play"]');
    if (btn) {
      btn.className = `button ${sandboxRuntime.running ? "button-outline" : "button-primary"}`;
      btn.textContent = sandboxRuntime.running ? "⏸ Tạm dừng" : (sandboxRuntime.entities.length ? "▶ Tiếp tục chạy" : "▶ Bắt đầu chạy");
    }
    syncSandboxLayersAndDOM();
  } else if (action === "sim-speed") {
    const levels = [1, 2, 4, 8];
    const requested = Number(data.speed);
    const nextSpeed = levels.includes(requested)
      ? requested
      : levels[(levels.indexOf(sandboxRuntime.speedMultiplier) + 1) % levels.length];
    sandboxRuntime.speedMultiplier = nextSpeed;
    document.querySelectorAll('[data-action="sim-speed"]').forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.speed) === nextSpeed);
    });
    syncSandboxLayersAndDOM();
  } else if (action === "sim-reset") {
    await resetSandboxToCleanState(state.hubs);
    state.selectedScenario = null;
    saveState();
    render();
    showToast("Đã đặt lại môi trường Sandbox về trạng thái ban đầu.");
  } else if (action === "sim-toggle-draw-mode") {
    sandboxRuntime.drawMode = !sandboxRuntime.drawMode;
    const btn = document.querySelector('[data-action="sim-toggle-draw-mode"]');
    if (btn) {
      btn.className = `button ${sandboxRuntime.drawMode ? "button-primary" : "button-outline"} flex-fill`;
      btn.textContent = sandboxRuntime.drawMode ? "✓ Đang bật: Quét kéo vòng tròn trên bản đồ" : "Chế độ: Kéo di chuyển bản đồ";
    }
    syncSandboxLayersAndDOM();
  } else if (action === "sim-chaos") {
    triggerBatchChaos(data.chaos);
  } else if (action === "sim-hub-adjust") {
    adjustSandboxHub(data.hub, data.field, Number(data.delta) || 0);
  } else if (action === "sim-select-entity") {
    sandboxRuntime.selectedEntityId = id;
    syncSandboxLayersAndDOM();
  } else if (action === "sim-entity-status") {
    updateSandboxEntity(id, { status: data.status });
    showToast(`Đã cập nhật trạng thái cho đối tượng ${id}.`);
  } else if (action === "exec-sandbox-dispatch") {
    executeSandboxDispatch({
      sourceHubId: data.source,
      destinationHubId: data.destination,
      quantity: Number(data.quantity) || 1,
    });
  } else if (action === "apply-sandbox-dispatch") {
    state.dispatchSourceId = data.source || "metro";
    state.dispatchDestinationId = data.destination || "services";
    state.dispatchQuantity = Number.parseInt(data.quantity || "6", 10) || 6;
    state.dispatchDraft = true;
    if (setPage) setPage("dispatch");
    else {
      state.operatorPage = "dispatch";
      render();
    }
    showToast("Đã chuyển khuyến nghị sang trang Điều phối phương tiện.");
  } else if (action === "quantity") {
    const valueNode = document.getElementById("quantity-value");
    if (!valueNode) return true;
    const current = Number.parseInt(valueNode.textContent, 10) || 1;
    const maxSource = Number(document.getElementById("dispatch-source")?.selectedOptions?.[0]?.dataset.availableVehicles || 34);
    const destOpt = document.getElementById("dispatch-destination")?.selectedOptions?.[0];
    const maxDestParking = Number(destOpt?.dataset.freeParking || 34);
    const maxDestGreen = Number(destOpt?.dataset.maxGreen || maxDestParking);
    const maximum = Math.max(1, Math.min(34, maxSource, maxDestGreen > 0 ? maxDestGreen : maxDestParking));
    const next = Math.max(1, Math.min(maximum, current + Number(delta)));
    state.dispatchQuantity = next;
    render();
  } else {
    return false;
  }
  return true;
}
