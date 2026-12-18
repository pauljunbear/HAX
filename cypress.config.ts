import { randomUUID } from 'node:crypto';
import { defineConfig } from 'cypress';

export default defineConfig({
  // A prior export must never count as proof if Cypress cannot clear the last run.
  downloadsFolder: `cypress/downloads/${randomUUID()}`,
  e2e: {
    baseUrl: 'http://localhost:3000',
    supportFile: 'cypress/support/e2e.ts',
    specPattern: 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}',
    video: false,
    screenshotOnRunFailure: true,
    viewportWidth: 1280,
    viewportHeight: 720,
  },
  component: {
    devServer: {
      framework: 'next',
      bundler: 'webpack',
    },
  },
});
