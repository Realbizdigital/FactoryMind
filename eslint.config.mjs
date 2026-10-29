import nextVitals from 'eslint-config-next/core-web-vitals';
const config = [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      '.security/tests/**',
      'security-reports/**',
    ],
  },
  ...nextVitals,
];
export default config;
