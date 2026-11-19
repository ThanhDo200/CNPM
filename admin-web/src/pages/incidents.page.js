import { icon } from "/shared/ui/icons.js";
import { activeIncidentCount } from "/shared/ui/format.js";

export function renderIncidents(state) {
  return `<div class="incident-summary"><span class="incident-summary-icon">${icon("alert")}</span><div><b>${activeIncidentCount(state)} sự cố đang cần xử lý</b><p>Sự cố được gửi từ tài khoản sinh viên và lưu trên máy chủ.</p></div><span class="live-pill"><i></i> Theo dõi trực tiếp</span></div>
    <div class="incident-list">${state.incidents.map((incident) => `<article class="incident-card ${incident.status === "Đã xử lý" ? "incident-resolved" : ""}"><span class="incident-icon ${incident.severity}">${icon(incident.severity === "critical" ? "alert" : "plug")}</span><div class="incident-content"><div class="incident-title-row"><div><span class="incident-code">${escapeHtml(incident.code || incident.id)} · ${escapeHtml(incident.time)}</span><h3>${escapeHtml(incident.title)}</h3></div><span class="status-tag ${incident.status === "Đã xử lý" ? "status-green" : incident.status === "Đang xử lý" ? "status-blue" : incident.severity === "critical" ? "status-red" : "status-amber"}"><i></i>${escapeHtml(incident.status)}</span></div><p>${icon("pin")} ${escapeHtml(incident.location)}</p>${incident.description ? `<p>${escapeHtml(incident.description)}</p>` : ""}<div class="incident-actions">${incident.status === "Đã xử lý" ? '<span class="resolved-note">Đã ghi nhận xử lý</span>' : `${incident.status !== "Đang xử lý" ? `<button class="button button-outline" data-action="incident-progress" data-id="${incident.id}">Bắt đầu xử lý</button>` : ""}<button class="button button-primary" data-action="resolve-incident" data-id="${incident.id}">Đánh dấu đã xử lý</button><button class="text-button" data-action="incident-detail" data-id="${incident.id}">Xem chi tiết ${icon("arrow")}</button>`}</div></div></article>`).join("")}
    ${!state.incidents.length ? '<div class="empty-state-card"><span class="empty-icon">' + icon("leaf") + '</span><h2>Mạng lưới đang ổn định</h2><p>Chưa có sự cố nào cần xử lý.</p></div>' : ""}</div>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}
