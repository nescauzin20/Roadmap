export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBcFXQhlOLwEPxQR10sWe2FVpaHQO3nhC0",
  authDomain: "road-map-b4b29.firebaseapp.com",
  projectId: "road-map-b4b29",
  storageBucket: "road-map-b4b29.firebasestorage.app",
  messagingSenderId: "807738838560",
  appId: "1:807738838560:web:e3a479a9c1c8a314fd3645",
  measurementId: "G-5CGRNMJ45K"
};

export const ADMIN_EMAILS = [
  "kaio132180@gmail.com"
];

export const ROADMAP_DOC_REF_PATH = ["roadmaps", "principal"];

export const DEFAULT_DATA = {
  nodes: [
    {
      id: "1",
      nome: "PLANS",
      titulo: "PLANS RC",
      status: "working",
      resumo: "ROOMS CREATOR PLANS RELEASE",
      descricao: "",
      x: 100,
      y: 220,
      conexoes: []
    }
  ]
};

export const STATUS_LABEL = {
  working: "✅ feature working",
  bugs: "⚠️ feature with bugs",
  later: "⏳ work in the feature later",
  almost: "⌛ feature almost finished",
  inprogress: "🛠️ working in the feature",
  concluido: "✅ feature working",
  andamento: "🛠️ working in the feature",
  pendente: "⏳ work in the feature later",
  bloqueado: "⚠️ feature with bugs"
};

export const STATUS_COLOR = {
  working: "#22c55e",
  bugs: "#f59e0b",
  later: "#a855f7",
  almost: "#06b6d4",
  inprogress: "#3b82f6"
};

export const STATUS_GRADIENT = {
  working: "linear-gradient(135deg, #166534, #22c55e)",
  bugs: "linear-gradient(135deg, #92400e, #f59e0b)",
  later: "linear-gradient(135deg, #581c87, #a855f7)",
  almost: "linear-gradient(135deg, #155e75, #06b6d4)",
  inprogress: "linear-gradient(135deg, #1d4ed8, #3b82f6)"
};

export function normalizeStatus(status) {
  const map = {
    concluido: "working",
    andamento: "inprogress",
    pendente: "later",
    bloqueado: "bugs"
  };
  return STATUS_COLOR[status] ? status : (map[status] || "later");
}
