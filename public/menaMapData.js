// Self-contained MENA Dark-Ops Vector GIS Basemap Data (Zero API Keys, EPSG:3857 compatible)
// Coordinates are [lat, lon]

export const LAND_COUNTRIES = [
  // Core Corridor Countries (highlighted slightly brighter slate)
  {
    name: 'EGYPT',
    core: true,
    labelPos: [26.8, 29.6],
    poly: [
      [31.26, 32.30], // Port Said
      [31.50, 31.80], // Damietta
      [31.58, 31.10], // Baltim (Delta apex)
      [31.42, 30.38], // Rosetta
      [31.20, 29.92], // Alexandria
      [30.85, 28.95], // El Alamein
      [31.35, 27.25], // Marsa Matruh
      [31.58, 25.15], // Sallum (Libya border)
      [29.15, 25.00], // Siwa border
      [22.00, 25.00], // SW Egypt corner
      [22.00, 36.88], // Halayeb / Sudan Red Sea border
      [23.95, 35.50], // Berenice
      [25.07, 34.89], // Marsa Alam
      [26.10, 34.28], // Quseir
      [27.25, 33.83], // Hurghada
      [28.35, 33.08], // Ras Gharib
      [29.96, 32.55], // Suez
      [29.05, 33.12], // Abu Zenima (Sinai W)
      [28.23, 33.62], // El Tor
      [27.85, 34.30], // Sharm El-Sheikh
      [28.50, 34.52], // Dahab
      [29.50, 34.90], // Taba
      [31.25, 34.22], // Rafah
      [31.14, 33.80], // El Arish
      [31.10, 32.95], // Bardawil
    ],
  },
  {
    name: 'SAUDI ARABIA',
    core: true,
    labelPos: [24.2, 44.8],
    poly: [
      [29.35, 34.95], // Haql / Aqaba
      [31.50, 37.00], // Turaif / Jordan border
      [32.15, 39.20], // Northern tip
      [29.12, 46.55], // Hafar al-Batin / Kuwait border
      [28.53, 48.42], // Khafji
      [27.01, 49.66], // Jubail
      [26.42, 50.10], // Dammam / Khobar
      [25.60, 50.25], // Half Moon Bay
      [24.65, 50.82], // Salwa / Qatar border
      [24.06, 51.58], // Batha / UAE border
      [22.70, 55.20], // Oman/UAE tripoint
      [19.00, 52.00], // Rub al Khali / Oman border
      [17.40, 47.00], // Najran / Yemen border
      [16.40, 42.78], // Jazan south coast
      [17.75, 41.90], // Al Qahmah
      [19.12, 41.08], // Al Qunfudhah
      [21.49, 39.18], // Jeddah
      [22.80, 38.98], // Rabigh
      [24.09, 38.06], // Yanbu
      [25.05, 37.26], // Umluj
      [26.22, 36.45], // Al Wajh
      [27.35, 35.70], // Duba
      [28.10, 34.65], // Ras Al Sheikh Hamid
    ],
  },
  {
    name: 'UAE',
    core: true,
    labelPos: [23.8, 54.1],
    poly: [
      [24.06, 51.58], // Western border (Sila)
      [24.15, 52.70], // Ruwais
      [24.47, 54.37], // Abu Dhabi
      [25.01, 55.06], // Jebel Ali
      [25.27, 55.30], // Dubai
      [25.79, 55.94], // Ras Al Khaimah
      [26.05, 56.10], // Northern tip
      [25.12, 56.34], // Fujairah (East coast)
      [24.22, 55.76], // Al Ain
      [22.70, 55.20], // Southern desert corner
    ],
  },

  // Neighboring Regional Countries (darker context slate)
  {
    name: 'QATAR',
    core: false,
    poly: [
      [24.65, 50.82], [25.45, 50.76], [26.15, 51.21], [25.80, 51.56],
      [25.29, 51.55], [24.62, 51.45],
    ],
  },
  {
    name: 'KUWAIT',
    core: false,
    poly: [
      [29.12, 46.55], [30.10, 47.70], [29.98, 48.08], [29.37, 47.98],
      [28.53, 48.42],
    ],
  },
  {
    name: 'OMAN',
    core: false,
    labelPos: [21.3, 56.6],
    poly: [
      [24.22, 55.76], [24.85, 56.45], [23.60, 58.55], [22.56, 59.52],
      [20.50, 58.92], [17.02, 54.09], [16.65, 53.10], [19.00, 52.00],
      [22.70, 55.20],
    ],
  },
  {
    name: 'YEMEN',
    core: false,
    labelPos: [15.5, 47.5],
    poly: [
      [16.40, 42.78], [17.40, 47.00], [19.00, 52.00], [16.65, 53.10],
      [14.53, 49.12], [12.78, 45.03], [12.64, 43.35], [14.80, 42.95],
    ],
  },
  {
    name: 'JORDAN',
    core: false,
    labelPos: [31.2, 36.8],
    poly: [
      [29.50, 34.95], [31.10, 35.40], [32.70, 35.65], [32.35, 39.20],
      [31.50, 37.00],
    ],
  },
  {
    name: 'LEVANT',
    core: false,
    poly: [
      [31.25, 34.22], [32.08, 34.77], [33.89, 35.50], [35.80, 35.90],
      [36.80, 36.80], [37.00, 42.30], [34.50, 41.00], [32.70, 35.65],
      [31.10, 35.40], [29.50, 34.90],
    ],
  },
  {
    name: 'IRAQ',
    core: false,
    labelPos: [33.2, 43.8],
    poly: [
      [32.35, 39.20], [34.50, 41.00], [37.00, 42.30], [36.50, 45.50],
      [33.80, 46.20], [30.40, 48.00], [29.98, 48.08], [30.10, 47.70],
      [29.12, 46.55],
    ],
  },
  {
    name: 'IRAN (GULF RIM)',
    core: false,
    labelPos: [29.8, 53.5],
    poly: [
      [30.40, 48.00], [33.80, 46.20], [36.50, 45.50], [37.00, 60.50],
      [25.20, 61.50], [25.60, 57.75], [27.18, 56.28], [26.85, 53.30],
      [28.95, 50.83], [30.10, 49.55],
    ],
  },
  {
    name: 'LIBYA (EAST)',
    core: false,
    labelPos: [27.5, 22.2],
    poly: [
      [31.58, 25.15], [32.10, 24.00], [32.90, 22.00], [32.10, 20.05],
      [30.80, 19.20], [18.50, 19.20], [22.00, 25.00], [29.15, 25.00],
    ],
  },
  {
    name: 'SUDAN (NORTH)',
    core: false,
    labelPos: [19.4, 30.8],
    poly: [
      [22.00, 25.00], [17.50, 25.00], [17.50, 38.60], [19.60, 37.22],
      [22.00, 36.88],
    ],
  },
];

export const WATER_FEATURES = [
  // Nile Main Stem (Sudan -> Lake Nasser -> Luxor -> Cairo)
  [
    [18.00, 31.80], [21.95, 31.32], [23.97, 32.88], [25.69, 32.64],
    [26.56, 31.70], [27.18, 31.18], [28.10, 30.75], [29.07, 31.10],
    [30.04, 31.24],
  ],
  // Nile Delta Rosetta Branch (Cairo -> Rosetta)
  [
    [30.18, 31.12], [30.75, 30.78], [31.42, 30.38],
  ],
  // Nile Delta Damietta Branch (Cairo -> Damietta)
  [
    [30.18, 31.12], [30.79, 31.26], [31.50, 31.80],
  ],
  // Suez Canal (Suez -> Port Said)
  [
    [29.96, 32.55], [30.58, 32.27], [31.26, 32.30],
  ],
];

// Subtle background regional highway network (gives realistic Mapbox Dark Studio road context)
export const REGIONAL_HIGHWAYS = [
  // Cairo -> Suez -> Ain Sokhna
  [[30.04, 31.24], [30.08, 31.85], [29.96, 32.55]],
  // Cairo -> Port Said / Ismailia
  [[30.04, 31.24], [30.59, 32.27], [31.26, 32.30]],
  // Cairo -> Upper Egypt (Asyut -> Luxor -> Aswan)
  [[30.04, 31.24], [28.10, 30.75], [27.18, 31.18], [25.69, 32.64], [24.09, 32.90]],
  // Alexandria -> Marsa Matruh coastal road
  [[31.20, 29.92], [30.85, 28.95], [31.35, 27.25]],
  // Riyadh -> Dammam Highway 40
  [[24.71, 46.68], [25.38, 49.59], [26.42, 50.09]],
  // Riyadh -> Qassim -> Madinah -> Yanbu
  [[24.71, 46.68], [26.33, 43.97], [24.47, 39.61], [24.09, 38.06]],
  // Jeddah -> Makkah -> Madinah
  [[21.49, 39.19], [21.39, 39.85], [24.47, 39.61]],
  // Jeddah -> Yanbu -> Tabuk -> Jordan
  [[21.49, 39.19], [24.09, 38.06], [28.38, 36.57], [31.95, 35.91]],
  // Dubai -> Abu Dhabi -> Muscat
  [[25.01, 55.06], [24.47, 54.37]],
  [[25.01, 55.06], [24.22, 55.76], [23.60, 58.55]],
];

export const CONTEXT_CITIES = [
  { name: 'Port Said', lat: 31.26, lon: 32.30, minZoom: 5.0 },
  { name: 'Suez', lat: 29.96, lon: 32.55, minZoom: 4.8 },
  { name: 'Tanta', lat: 30.79, lon: 31.00, minZoom: 6.2 },
  { name: 'Hurghada', lat: 27.25, lon: 33.83, minZoom: 4.6 },
  { name: 'Sharm', lat: 27.85, lon: 34.30, minZoom: 5.2 },
  { name: 'Luxor', lat: 25.69, lon: 32.64, minZoom: 4.6 },
  { name: 'Aswan', lat: 24.09, lon: 32.90, minZoom: 4.6 },
  { name: 'Amman', lat: 31.95, lon: 35.91, minZoom: 4.4 },
  { name: 'Kuwait', lat: 29.37, lon: 47.98, minZoom: 4.2 },
  { name: 'Doha', lat: 25.29, lon: 51.53, minZoom: 4.2 },
  { name: 'Abu Dhabi', lat: 24.47, lon: 54.37, minZoom: 4.8 },
  { name: 'Muscat', lat: 23.60, lon: 58.55, minZoom: 4.2 },
  { name: 'Madinah', lat: 24.47, lon: 39.61, minZoom: 4.5 },
  { name: 'Yanbu', lat: 24.09, lon: 38.06, minZoom: 5.2 },
  { name: 'Tabuk', lat: 28.38, lon: 36.57, minZoom: 4.8 },
  { name: 'Jubail', lat: 27.01, lon: 49.66, minZoom: 5.4 },
];

export const SEA_LABELS = [
  { text: 'MEDITERRANEAN SEA', lat: 33.1, lon: 29.5 },
  { text: 'RED SEA', lat: 23.1, lon: 37.2 },
  { text: 'ARABIAN GULF', lat: 26.9, lon: 51.5 },
  { text: 'GULF OF OMAN', lat: 24.7, lon: 58.0 },
];
