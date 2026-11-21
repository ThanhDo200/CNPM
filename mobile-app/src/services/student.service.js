import { state, saveState, showToast } from "/shared/services/state.service.js";
import {
  cancelReservation,
  completeReservation,
  createDemoTopUp,
  fetchStudentState,
  fetchWalletTransactions,
  finishTrip,
  registerOwnedVehicle,
  removeOwnedVehicle,
  requestOwnedVehicleCharging,
  pickupOwnedVehicle,
  requestCharging,
  reserveResource,
  simulateLowBattery,
  startTrip,
  submitIncident,
  syncOwnedVehicleLocation,
} from "/shared/services/business.client.js";
import { fetchHubs, getDevicePosition } from "/shared/services/location.service.js";
import { reservationDescription } from "/shared/ui/format.js";

async function refreshStudent({ refresh, render }) {
  const [student, hubs, history] = await Promise.all([
    fetchStudentState(),
    fetchHubs(),
    fetchWalletTransactions(),
  ]);
  state.trust = student.trust;
  state.walletBalance = student.walletBalance;
  state.reservation = student.reservation;
  state.trip = student.trip;
  state.ownedVehicles = student.ownedVehicles;
  state.chargingSessions = student.chargingSessions;
  state.hubs = hubs;
  state.walletTransactions = history.transactions;
  if (refresh) await refresh();
  render();
}

export async function handleStudentAction(action, data, context) {
  const { render } = context;
  const { kind, hub, amount, filter, name, ownedVehicleId } = data;
  if (action === "reserve") {
    const activeOwnedSession = (state.chargingSessions || []).find(
      (s) => s.ownedVehicleId
        && (["queued", "charging"].includes(s.status) || (s.status === "completed" && Boolean(s.pickupDeadlineAt))),
    );
    if (activeOwnedSession) {
      showToast(
        activeOwnedSession.status === "completed"
          ? "Quota = 1: Xe cá nhân của bạn vừa sạc đầy và đang chờ xác nhận lấy xe tại mục Tài khoản."
          : "Quota = 1: Bạn đang có phương tiện cá nhân sạc/chờ sạc tại Hub. Vui lòng hoàn tất và lấy xe trước khi đặt dịch vụ khác.",
        "error",
      );
      return true;
    }
    if (kind === "parking" || kind === "charging") {
      if (state.trip) {
        showToast("Bạn đang trong chuyến đi xe dùng chung chưa kết thúc. Nếu xe pin yếu, hãy dùng nút đặt sạc ngay trong màn Chuyến đi.", "error");
        return true;
      }
      if (state.reservation) {
        showToast("Bạn đang có một lượt đặt chỗ còn hiệu lực.", "error");
        return true;
      }
      const isBusy = (v) => ["queued", "charging"].includes(v.status)
        || (v.chargingSession?.status === "completed" && Boolean(v.chargingSession?.pickupDeadlineAt))
        || (kind === "charging" && Number(v.battery) >= 100);
      const eligible = (state.ownedVehicles || []).find((v) => !isBusy(v));
      state.pendingPersonalReserve = {
        hubId: hub,
        kind,
        ownedVehicleId: eligible?.id || "",
      };
      render();
      return true;
    }
    const preferredDest = kind === "vehicle" && state.routeDestinationHubId && state.routeDestinationHubId !== hub
      ? state.routeDestinationHubId
      : undefined;
    const result = await reserveResource(hub, kind, preferredDest);
    state.reservation = result.reservation;
    await refreshStudent(context);
    if (state.reservation?.status === "queued") {
      const hubObj = state.hubs.find((h) => h.id === hub);
      showToast(`Đã vào hàng đợi vị trí #${state.reservation.queuePosition || 1} tại ${hubObj?.name || "Hub"}.`);
    } else {
      showToast(`${reservationDescription(state.reservation, state)} đã được giữ chỗ.`);
    }
  } else if (action === "select-reserve-vehicle") {
    if (state.pendingPersonalReserve && ownedVehicleId) {
      state.pendingPersonalReserve = {
        ...state.pendingPersonalReserve,
        ownedVehicleId,
      };
      render();
    }
  } else if (action === "close-reserve-modal") {
    state.pendingPersonalReserve = null;
    render();
  } else if (action === "go-register-owned") {
    state.pendingPersonalReserve = null;
    if (context.setPage) context.setPage("wallet");
    else {
      state.studentPage = "wallet";
      render();
    }
  } else if (action === "confirm-personal-reserve") {
    const pending = state.pendingPersonalReserve;
    if (!pending) return true;
    const selectedId = document.querySelector('input[name="reserve-owned-vehicle"]:checked')?.value || pending.ownedVehicleId;
    if (!selectedId) {
      showToast("Vui lòng chọn phương tiện cá nhân bạn đang sử dụng.", "error");
      return true;
    }
    const result = await reserveResource(pending.hubId, pending.kind, undefined, selectedId);
    state.pendingPersonalReserve = null;
    state.reservation = result.reservation;
    await refreshStudent(context);
    if (state.reservation?.status === "queued") {
      const hubObj = state.hubs.find((h) => h.id === pending.hubId);
      showToast(`Đã vào hàng đợi vị trí #${state.reservation.queuePosition || 1} tại ${hubObj?.name || "Hub"}.`);
    } else {
      showToast(`${reservationDescription(state.reservation, state)} đã được giữ chỗ.`);
    }
  } else if (action === "cancel-reservation") {
    if (!state.reservation) return true;
    await cancelReservation(state.reservation.id);
    await refreshStudent(context);
    showToast("Lượt đặt đã được hủy.");
  } else if (action === "complete-reservation") {
    if (!state.reservation) return true;
    const result = await completeReservation(state.reservation.id);
    await refreshStudent(context);
    if (result?.startedCharging) {
      showToast("Đã bắt đầu phiên sạc tại trụ! Bạn có thể theo dõi tiến độ % pin trong mục Tài khoản.");
    } else {
      showToast("Đã hoàn tất và giải phóng tài nguyên tại Hub.");
    }
  } else if (action === "start-trip") {
    if (!state.reservation || state.reservation.kind !== "vehicle") return true;
    const selectedDest = document.getElementById("trip-destination-hub")?.value || state.reservation.destinationHubId;
    await startTrip(state.reservation.id, selectedDest);
    await refreshStudent(context);
    showToast("Chuyến đi đã bắt đầu. Hệ thống đang theo dõi lộ trình GPS.");
  } else if (action === "end-trip") {
    if (!state.trip) return true;
    const result = await finishTrip(state.trip.id);
    await refreshStudent(context);
    const bonusText = result?.trustBonus > 0
      ? `Hoàn thành hành trình (+${result.trustBonus} điểm uy tín).`
      : result?.trustBonus < 0
        ? `Trả xe trễ hạn (${result.trustBonus} điểm uy tín).`
        : "Đã kết thúc chuyến đi.";
    showToast(`Đã kết thúc chuyến đi. ${bonusText}`);
  } else if (action === "report-midroute") {
    const result = await submitIncident("Xe gặp sự cố hỏng giữa đường, dừng an toàn chờ xe cứu hộ thu hồi", "midroute");
    await refreshStudent(context);
    showToast(`Đã ghi nhận sự cố ${result.incident.code}. Phương tiện dừng an toàn, chờ đội cứu hộ lưu động thu hồi (không trừ điểm uy tín).`);
  } else if (action === "report") {
    const result = await submitIncident("Báo sự cố và đưa xe về Hub khẩn cấp", "to_hub");
    await refreshStudent(context);
    showToast(`Đã gửi báo hỏng ${result.incident.code}. Đã khóa khẩn cấp 1 ô tại Hub gần nhất!`);
  } else if (action === "simulate-battery") {
    if (!state.trip) return true;
    await simulateLowBattery(state.trip.id);
    await refreshStudent(context);
    showToast("Đã ghi nhận mô phỏng pin yếu (< 20%) cho chuyến đi.");
  } else if (action === "request-charge") {
    if (!state.trip || state.trip.battery >= 20 || state.trip.chargeRequested) return true;
    const res = await requestCharging(state.trip.id);
    await refreshStudent(context);
    showToast(res?.message || "Đã giữ chỗ sạc ưu tiên tại Hub gần nhất.");
  } else if (action === "register-owned-vehicle") {
    const result = await registerOwnedVehicle(name);
    state.deviceEnrollment = {
      deviceId: result.vehicle.deviceId,
      deviceToken: result.deviceToken,
      topic: result.topic,
    };
    await refreshStudent(context);
    state.studentPage = "wallet";
    render();
    showToast("Phương tiện IoT đã được đăng ký. Hãy sao chép token thiết bị.");
  } else if (action === "request-owned-charge") {
    showToast("Vui lòng chọn Trụ sạc trực tiếp tại trang Tổng quan hoặc Các Hub.", "info");
    if (context.setPage) context.setPage("hubs");
  } else if (action === "pickup-owned-charge") {
    await pickupOwnedVehicle(ownedVehicleId);
    await refreshStudent(context);
    showToast("Đã xác nhận lấy xe cá nhân khỏi trụ sạc thành công.");
  } else if (action === "remove-owned-vehicle") {
    const label = data.vehicleName || "phương tiện này";
    if (!window.confirm(`Bạn có chắc muốn gỡ "${label}" khỏi tài khoản không? Mã kết nối IoT của xe này sẽ ngừng hoạt động.`)) {
      return true;
    }
    const result = await removeOwnedVehicle(ownedVehicleId);
    if (state.deviceEnrollment?.deviceId && state.deviceEnrollment.deviceId === result?.deleted?.deviceId) {
      state.deviceEnrollment = null;
    }
    await refreshStudent(context);
    showToast(`Đã gỡ phương tiện "${result?.deleted?.name || label}" khỏi tài khoản.`);
  } else if (action === "sync-owned-gps") {
    let location;
    try {
      location = await getDevicePosition();
    } catch {
      location = { latitude: 10.8814, longitude: 106.8016 };
    }
    await syncOwnedVehicleLocation(ownedVehicleId, location);
    await refreshStudent(context);
    showToast(`Đã cập nhật GPS IoT (${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}). Bạn có thể chọn Ô đỗ hoặc Trụ sạc tại trang Các Hub.`);
  } else if (action === "test-owned-telemetry") {
    const enrollment = state.deviceEnrollment;
    if (!enrollment?.deviceId || !enrollment?.deviceToken) {
      throw new Error("Không còn thông tin token thiết bị trên phiên hiện tại.");
    }
    let location = { latitude: 10.8814, longitude: 106.8016 };
    try {
      location = await getDevicePosition();
    } catch {
      // Dùng tọa độ Ga Metro ĐHQG khi trình duyệt chưa cấp quyền GPS
    }
    const response = await fetch(`/api/iot/vehicles/${encodeURIComponent(enrollment.deviceId)}/telemetry`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${enrollment.deviceToken}`,
      },
      body: JSON.stringify({
        latitude: location.latitude,
        longitude: location.longitude,
        battery: 35,
      }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `Gửi telemetry thất bại (${response.status}).`);
    }
    await refreshStudent(context);
    showToast(`Thiết bị ${enrollment.deviceId} đã gửi GPS & pin 35% thành công (HTTP ${response.status})!`);
  } else if (action === "contribute") {
    const value = Number(amount);
    if (!Number.isSafeInteger(value) || value < 1000) {
      showToast("Nhập số tiền tối thiểu 1.000đ.", "error");
      return true;
    }
    const result = await createDemoTopUp(value);
    await refreshStudent(context);
    showToast(`Đã đóng góp ${new Intl.NumberFormat("vi-VN").format(value)}đ → +${result.trustPoints.toFixed(2)} điểm · ${result.reference}`);
  } else if (action === "credit-preset") {
    const input = document.getElementById("wallet-amount");
    if (input) {
      input.value = amount;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  } else if (action === "filter") {
    state.hubFilter = filter;
    saveState();
    render();
  } else {
    return false;
  }
  return true;
}
