import { icon } from "./icons.js";

export function hubCapacity(hub) {
  const totalVehicles = Number(hub.totalBikes ?? hub.bikes ?? 0);
  const totalSlots = totalVehicles + Number(hub.parking ?? 0) + Number(hub.chargers ?? 0);
  if (totalSlots <= 0) return 0;
  return Math.round((totalVehicles / totalSlots) * 100);
}

export function statusForHub(hub) {
  const level = hubCapacity(hub);
  if (level > 80) return { text: "Dư xe", className: "status-red" };
  if (level < 20) return { text: "Thiếu xe", className: "status-amber" };
  return { text: "Ổn định", className: "status-green" };
}

export function hubCard(hub, state, compact = false) {
  const status = statusForHub(hub);
  const capacity = hubCapacity(hub);
  return `<article class="hub-card shadow-sm ${compact ? "hub-card-compact" : ""}">
    <div class="hub-card-top"><span class="hub-pin ${hub.tone}">${icon("pin")}</span><span class="status-tag ${status.className}"><i></i>${status.text}</span></div>
    <div class="hub-name-row"><div><h3>${hub.name}</h3><p>${hub.area}</p></div>${icon("arrow", "subtle-arrow")}</div>
    <div class="hub-inventory">
      <div class="inventory-item ${state.hubFilter === "vehicle" ? "resource-highlight" : ""}" data-resource="vehicle"><span>${icon("bike")} Xe sẵn sàng</span><strong>${hub.bikes}</strong></div>
      <div class="inventory-item ${state.hubFilter === "parking" ? "resource-highlight" : ""}" data-resource="parking"><span>${icon("parking")} Ô đỗ trống</span><strong>${hub.parking}</strong></div>
      <div class="inventory-item ${state.hubFilter === "charging" ? "resource-highlight" : ""}" data-resource="charging"><span>${icon("plug")} Trụ sạc trống</span><strong>${hub.chargers}</strong></div>
    </div>
    ${compact ? `<div class="capacity-line"><span>Mức sử dụng xe</span><span>${capacity}%</span><div class="progress-track progress"><i class="progress-bar ${status.className}" style="width:${Math.max(capacity, 4)}%"></i></div></div>` : `<div class="hub-card-actions"><button class="button button-outline" data-action="reserve" data-kind="vehicle" data-hub="${hub.id}">Đặt xe</button><button class="button button-soft" data-action="reserve" data-kind="parking" data-hub="${hub.id}">Ô đỗ</button><button class="button button-soft" data-action="reserve" data-kind="charging" data-hub="${hub.id}">Trụ sạc</button></div>`}
  </article>`;
}
