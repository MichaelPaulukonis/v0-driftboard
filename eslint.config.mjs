import nextVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = [
  ...nextVitals,
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "coverage/**",
      "dist/**",
      "admin-dashboard/**",
      "playwright-report/**",
      "test-results/**",
    ],
  },
];

export default eslintConfig;
