import { icon } from "/shared/ui/icons.js";
import { hubCard } from "/shared/ui/hub-card.js";
import { renderStudentRoadMap } from "/shared/ui/road-map.js";

export function renderHubs(state) {
  return `<div class="filter-row d-flex align-items-center gap-2 mb-3"><button class="filter-chip btn btn-sm ${state.hubFilter === "all" ? "selected btn-success" : "btn-outline-secondary"}" data-action="filter" data-filter="all">${icon("grid")} Tất cả tài nguyên</button><button class="filter-chip btn btn-sm ${state.hubFilter === "vehicle" ? "selected btn-success" : "btn-outline-secondary"}" data-action="filter" data-filter="vehicle">${icon("bike")} Xe điện</button><button class="filter-chip btn btn-sm ${state.hubFilter === "parking" ? "selected btn-success" : "btn-outline-secondary"}" data-action="filter" data-filter="parking">${icon("parking")} Chỗ đỗ</button><button class="filter-chip btn btn-sm ${state.hubFilter === "charging" ? "selected btn-success" : "btn-outline-secondary"}" data-action="filter" data-filter="charging">${icon("plug")} Trụ sạc</button><span class="filter-result badge bg-light text-secondary border ms-auto">${String(state.hubs.length).padStart(2, "0")} HUB ĐANG HOẠT ĐỘNG</span></div>
    <div class="hubs-intro"><div><h2>Chọn Hub cho hành trình</h2><p>Tình trạng phương tiện, chỗ đỗ và trụ sạc được cập nhật theo thời gian thực.</p></div><span class="live-pill"><i></i> Trực tiếp</span></div>
    ${renderStudentRoadMap(state)}
    <div class="hub-grid hub-grid-large mt-3">${state.hubs.map((hub) => hubCard(hub, state)).join("")}</div>`;
}
