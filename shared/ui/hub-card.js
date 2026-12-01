import { icon } from "./icons.js";

export function hubCapacity(hub) {
  const totalVehicles = Math.max(
    0,
    Number(hub.occupiedSlots ?? hub.totalBikes ?? hub.totalVehicles ?? hub.bikes) || 0,
  );
  const explicitSlots = Math.max(0, Number(hub.totalSlots ?? hub.totalParkingSlots) || 0);
  const totalSlots = explicitSlots > 0
    ? explicitSlots
    : (totalVehicles + Math.max(0, Number(hub.parking ?? hub.freeParking) || 0));
  if (totalSlots <= 0) return 0;
  return Math.min(100, Math.round((totalVehicles / totalSlots) * 100));
}

export function statusForHub(hub) {
  const level = hubCapacity(hub);
  if (level > 80) return { text: "Dư xe", className: "status-red" };
  if (level < 20) return { text: "Thiếu xe", className: "status-amber" };
  return { text: "Ổn định", className: "status-green" };
}

export function suggestBalancedDispatch(sourceHub, destinationHub, options = {}) {
  if (!sourceHub || !destinationHub || sourceHub.id === destinationHub.id) return 0;
  const allowPreventive = Boolean(options.allowPreventive);

  const sourceVehicles = Math.max(
    0,
    Number(sourceHub.occupiedSlots ?? sourceHub.totalBikes ?? sourceHub.totalVehicles ?? sourceHub.bikes) || 0,
  );
  const sourceParking = Math.max(0, Number(sourceHub.parking ?? sourceHub.freeParking) || 0);
  const sourceUnheldPersonal = Math.max(0, Number(sourceHub.unheldIncomingPersonal) || 0);
  const effectiveSourceParking = Math.max(0, sourceParking - sourceUnheldPersonal);
  const baseSourceSlots = Math.max(
    0,
    Number(sourceHub.totalSlots ?? sourceHub.totalParkingSlots) || 0,
  ) || (sourceVehicles + effectiveSourceParking);

  const destVehicles = Math.max(
    0,
    Number(destinationHub.occupiedSlots ?? destinationHub.totalBikes ?? destinationHub.totalVehicles ?? destinationHub.bikes) || 0,
  );
  const destParking = Math.max(0, Number(destinationHub.parking ?? destinationHub.freeParking) || 0);
  const destUnheldPersonal = Math.max(0, Number(destinationHub.unheldIncomingPersonal) || 0);
  const effectiveDestParking = Math.max(0, destParking - destUnheldPersonal);
  const effectiveDestSlots = Math.max(
    0,
    Number(destinationHub.totalSlots ?? destinationHub.totalParkingSlots) || 0,
  ) || (destVehicles + effectiveDestParking);

  if (baseSourceSlots <= 0 || effectiveDestSlots <= 0) return 0;

  const postSourcePct = (q) => Math.min(
    100,
    Math.max(0, Math.round(((sourceVehicles - q) / baseSourceSlots) * 100)),
  );
  const postDestPct = (q) => Math.min(
    100,
    Math.max(0, Math.round(((destVehicles + q) / effectiveDestSlots) * 100)),
  );

  const sourcePct = postSourcePct(0);
  const destPct = postDestPct(0);
  const sourceIsRed = sourcePct > 80;
  const destIsAmber = destPct < 20;

  if (!sourceIsRed && !destIsAmber && !allowPreventive) return 0;
  if (!sourceIsRed && !destIsAmber && (sourcePct - destPct) < 20) return 0;

  const rawAvailAtSource = Math.max(
    0,
    Number(sourceHub.dispatchBikes ?? sourceHub.dispatchableVehicles ?? sourceHub.bikes ?? sourceHub.availableVehicles ?? 0) || 0,
  );
  const totalSharedAtSource = Math.max(
    0,
    Number(sourceHub.totalSharedBikes ?? sourceHub.totalSharedVehicles ?? sourceVehicles) || 0,
  );

  let minToExitRed = 0;
  if (sourceIsRed) {
    minToExitRed = sourceVehicles;
    for (let q = 1; q <= sourceVehicles; q += 1) {
      if (postSourcePct(q) <= 80) {
        minToExitRed = q;
        break;
      }
    }
  }
  let minToExitAmber = 0;
  if (destIsAmber) {
    minToExitAmber = effectiveDestSlots;
    for (let q = 1; q <= effectiveDestSlots; q += 1) {
      if (postDestPct(q) >= 20) {
        minToExitAmber = q;
        break;
      }
    }
  }
  const minToClearAlert = Math.max(minToExitRed, minToExitAmber);

  let availableAtSource = rawAvailAtSource;
  if (totalSharedAtSource < sourceVehicles && rawAvailAtSource > 0) {
    const minKeepShared = totalSharedAtSource >= 3 ? 2 : (totalSharedAtSource >= 2 ? 1 : 0);
    const nonDispatchableShared = Math.max(0, totalSharedAtSource - rawAvailAtSource);
    const preferredMax = Math.max(0, rawAvailAtSource - Math.max(0, minKeepShared - nonDispatchableShared));
    if (preferredMax >= minToClearAlert || !sourceIsRed) {
      availableAtSource = preferredMax;
    }
  }

  const physicalMax = Math.min(34, availableAtSource, effectiveDestParking);
  if (physicalMax < 1) return 0;

  let maxKeepSourceGreen = 0;
  for (let q = 1; q <= physicalMax; q += 1) {
    if (postSourcePct(q) >= 22) maxKeepSourceGreen = q;
    else break;
  }
  let maxKeepDestGreen = 0;
  for (let q = 1; q <= physicalMax; q += 1) {
    if (postDestPct(q) <= 78) maxKeepDestGreen = q;
    else break;
  }
  if ((sourceIsRed || destIsAmber) && maxKeepDestGreen < minToClearAlert) {
    for (let q = maxKeepDestGreen + 1; q <= physicalMax; q += 1) {
      if (postDestPct(q) <= 80) maxKeepDestGreen = q;
      else break;
    }
  }

  const hardGreenMax = Math.min(physicalMax, maxKeepSourceGreen, maxKeepDestGreen);
  if (hardGreenMax < 1) return 0;

  const equalizeK = Math.max(
    1,
    Math.round((sourceVehicles * effectiveDestSlots - destVehicles * baseSourceSlots) / (baseSourceSlots + effectiveDestSlots)),
  );
  const kSource50 = Math.max(0, Math.round(sourceVehicles - 0.50 * baseSourceSlots));
  const kDest50 = Math.max(0, Math.round(0.50 * effectiveDestSlots - destVehicles));

  if (!sourceIsRed && !destIsAmber) {
    const comfortFromSource = Math.max(0, Math.floor(sourceVehicles - 0.40 * baseSourceSlots));
    const comfortToDest = Math.max(0, Math.floor(0.60 * effectiveDestSlots - destVehicles));
    const preventiveQty = Math.min(hardGreenMax, comfortFromSource, comfortToDest, equalizeK);
    return preventiveQty >= 2 ? preventiveQty : 0;
  }

  let desiredK = equalizeK;
  if (sourceIsRed && !destIsAmber) {
    desiredK = Math.max(equalizeK, Math.min(kSource50, maxKeepDestGreen));
  } else if (destIsAmber && !sourceIsRed) {
    desiredK = Math.max(equalizeK, Math.min(kDest50, maxKeepSourceGreen));
  } else {
    desiredK = Math.max(equalizeK, Math.round((kSource50 + kDest50) / 2));
  }
  desiredK = Math.max(desiredK, minToClearAlert);

  const finalQty = Math.min(desiredK, hardGreenMax);
  if (finalQty === 1 && minToClearAlert > 1) return 0;
  return Math.max(0, finalQty);
}

export function maxSafeDestIntake(destinationHub) {
  if (!destinationHub) return 0;
  const destVehicles = Math.max(
    0,
    Number(destinationHub.occupiedSlots ?? destinationHub.totalBikes ?? destinationHub.totalVehicles ?? destinationHub.bikes) || 0,
  );
  const destParking = Math.max(0, Number(destinationHub.parking ?? destinationHub.freeParking) || 0);
  const destUnheldPersonal = Math.max(0, Number(destinationHub.unheldIncomingPersonal) || 0);
  const effectiveParking = Math.max(0, destParking - destUnheldPersonal);
  const totalSlots = Math.max(
    0,
    Number(destinationHub.totalSlots ?? destinationHub.totalParkingSlots) || 0,
  ) || (destVehicles + effectiveParking);
  if (totalSlots <= 0) return 0;
  let best = 0;
  for (let q = 1; q <= effectiveParking; q += 1) {
    if (Math.round(((destVehicles + q) / totalSlots) * 100) <= 80) best = q;
    else break;
  }
  return best;
}

export function findBestDispatchPlan(hubs = [], options = {}) {
  const allowPreventive = Boolean(options.allowPreventive);
  const candidates = [];
  for (const source of hubs) {
    const sPct = hubCapacity(source);
    for (const dest of hubs) {
      if (source.id === dest.id) continue;
      const dPct = hubCapacity(dest);
      const sRed = sPct > 80;
      const dAmber = dPct < 20;
      if (!sRed && !dAmber && !allowPreventive) continue;
      const quantity = suggestBalancedDispatch(source, dest, { allowPreventive });
      if (quantity < 1) continue;

      const sVehicles = Math.max(0, Number(source.occupiedSlots ?? source.totalBikes ?? source.bikes) || 0);
      const sEffParking = Math.max(0, (Number(source.parking) || 0) - (source.unheldIncomingPersonal ?? 0));
      const sSlotsAfter = Math.max(0, Number(source.totalSlots ?? source.totalParkingSlots) || 0) || (sVehicles + sEffParking);
      const afterSourcePct = sSlotsAfter > 0
        ? Math.min(100, Math.max(0, Math.round(((sVehicles - quantity) / sSlotsAfter) * 100)))
        : 0;

      const dVehicles = Math.max(0, Number(dest.occupiedSlots ?? dest.totalBikes ?? dest.bikes) || 0);
      const dEffParking = Math.max(0, (Number(dest.parking) || 0) - (dest.unheldIncomingPersonal ?? 0));
      const dSlotsAfter = Math.max(0, Number(dest.totalSlots ?? dest.totalParkingSlots) || 0) || (dVehicles + dEffParking);
      const afterDestPct = dSlotsAfter > 0
        ? Math.min(100, Math.max(0, Math.round(((dVehicles + quantity) / dSlotsAfter) * 100)))
        : 0;

      const clearsAlert = (!sRed || afterSourcePct <= 80) && (!dAmber || afterDestPct >= 20);
      const fixesDualImbalance = sRed && dAmber && clearsAlert;
      const severityScore = (sRed ? sPct - 80 : 0) + (dAmber ? 20 - dPct : 0);
      const deviationFrom50 = Math.abs(afterSourcePct - 50) + Math.abs(afterDestPct - 50);

      candidates.push({
        source,
        dest,
        quantity,
        sourcePct: sPct,
        destPct: dPct,
        afterSourcePct,
        afterDestPct,
        clearsAlert,
        fixesDualImbalance,
        isImbalance: sRed || dAmber,
        severityScore,
        deviationFrom50,
      });
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => (
    Number(b.isImbalance) - Number(a.isImbalance)
    || Number(b.fixesDualImbalance) - Number(a.fixesDualImbalance)
    || Number(b.clearsAlert) - Number(a.clearsAlert)
    || b.severityScore - a.severityScore
    || b.quantity - a.quantity
    || a.deviationFrom50 - b.deviationFrom50
  ));
  return candidates[0];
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
