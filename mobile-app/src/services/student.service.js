import { state, saveState, showToast } from "/shared/services/state.service.js";
import {
  cancelReservation,
  completeReservation,
  createDemoTopUp,
  fetchStudentState,
  fetchWalletTransactions,
  finishTrip,
  registerOwnedVehicle,
  requestOwnedVehicleCharging,
  pickupOwnedVehicle,
  requestCharging,
  reserveResource,
  simulateLowBattery,
  startTrip,
  submitIncident,
} from "/shared/services/business.client.js";
import { fetchHubs } from "/shared/services/location.service.js";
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
  } else if (action === "cancel-reservation") {
    if (!state.reservation) return true;
    await cancelReservation(state.reservation.id);
    await refreshStudent(context);
    showToast("Lượt đặt đã được hủy.");
  } else if (action === "complete-reservation") {
    if (!state.reservation) return true;
    await completeReservation(state.reservation.id);
    await refreshStudent(context);
    showToast("Đã hoàn tất và giải phóng tài nguyên tại Hub.");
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
    await requestOwnedVehicleCharging(ownedVehicleId);
    await refreshStudent(context);
    showToast("Đã đưa phương tiện vào hàng đợi sạc.");
  } else if (action === "pickup-owned-charge") {
    await pickupOwnedVehicle(ownedVehicleId);
    await refreshStudent(context);
    showToast("Đã xác nhận lấy xe cá nhân khỏi trụ sạc thành công.");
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
