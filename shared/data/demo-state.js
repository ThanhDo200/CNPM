export const INITIAL_HUBS = [
  { id: "metro", name: "Ga Metro ĐHQG", area: "Cổng chính · Khu A", bikes: 18, totalBikes: 18, parking: 2, chargers: 2, demand: "Cao điểm", tone: "lime" },
  { id: "dorm", name: "Ký túc xá khu A", area: "Đường Tạ Quang Bửu", bikes: 8, totalBikes: 8, parking: 8, chargers: 4, demand: "Ổn định", tone: "mint" },
  { id: "campus", name: "Khu Đại học Bách Khoa", area: "Tòa H1 · Làng Đại học", bikes: 5, totalBikes: 5, parking: 7, chargers: 2, demand: "Cần bổ sung", tone: "amber" },
  { id: "services", name: "Khu dịch vụ trung tâm", area: "Quảng trường trung tâm", bikes: 3, totalBikes: 3, parking: 10, chargers: 4, demand: "Thiếu xe", tone: "rose" },
];

export const INITIAL_INCIDENTS = [
  { id: "INC-024", title: "Xe đạp điện EB-218 mất tín hiệu", location: "Tuyến Ga Metro → KTX A", time: "2 phút trước", status: "Đang xác minh", severity: "critical" },
  { id: "INC-023", title: "Trụ sạc CH-04 tạm ngưng", location: "Khu Đại học Bách Khoa", time: "14 phút trước", status: "Đang xử lý", severity: "warning" },
];

export const INITIAL_STATE = {
  authReady: false,
  authMode: "login",
  authError: "",
  authSubmitting: false,
  user: null,
  locationStatus: "idle",
  locationShared: false,
  locationError: "",
  locationRecommendation: null,
  roadRoute: null,
  mapRouteStatus: "idle",
  mapRouteError: "",
  routeDestinationHubId: "metro",
  routeFromHubId: "metro",
  routeToHubId: "campus",
  role: "student",
  studentPage: "home",
  operatorPage: "overview",
  hubFilter: "all",
  hubs: INITIAL_HUBS,
  trust: 100,
  walletBalance: 0,
  walletAmount: 10000,
  walletSubmitting: false,
  walletTransactions: [],
  dispatches: [],
  dispatchDraft: false,
  reservation: null,
  trip: null,
  ownedVehicles: [],
  chargingSessions: [],
  deviceEnrollment: null,
  incidents: INITIAL_INCIDENTS,
  dispatchStatus: "Đề xuất mới",
  selectedScenario: null,
  scenarioRun: false,
};

export const STUDENT_NAV = [
  { id: "home", label: "Tổng quan", icon: "home" },
  { id: "hubs", label: "Các Hub", icon: "pin" },
  { id: "trip", label: "Chuyến đi", icon: "route" },
  { id: "wallet", label: "Tài khoản", icon: "wallet" },
];

export const OPERATOR_NAV = [
  { id: "overview", label: "Giám sát", icon: "grid" },
  { id: "dispatch", label: "Điều phối", icon: "shuffle" },
  { id: "incidents", label: "Sự cố", icon: "alert" },
  { id: "sandbox", label: "Mô phỏng", icon: "flask" },
];
