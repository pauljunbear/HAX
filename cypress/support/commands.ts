export const preview = 'canvas[aria-label="Edited preview"]';

export function visitStudio(path = '/studio') {
  cy.visit(path);
  cy.get(preview, { timeout: 45000 }).should('be.visible').and('have.attr', 'aria-busy', 'false');
  cy.get(preview)
    .should('have.attr', 'data-render')
    .and('match', /^(Worker|CPU|GPU(?: \+ CPU)?|Hybrid CPU) \/ /);
}

export function openRecipe(recipe: unknown) {
  cy.get('[data-testid="file-input"]').selectFile(
    {
      contents: Cypress.Buffer.from(JSON.stringify(recipe)),
      fileName: 'test-recipe.json',
      mimeType: 'application/json',
    },
    { force: true }
  );
}

// Electron needs the carriage-return text event to activate a focused button.
export function activateKey(key: 'Enter' | 'Escape') {
  const params = { key, code: key, windowsVirtualKeyCode: key === 'Enter' ? 13 : 27 };
  for (const type of ['keyDown', 'keyUp']) {
    cy.then(() =>
      Cypress.automation('remote:debugger:protocol', {
        command: 'Input.dispatchKeyEvent',
        params: { ...params, type, text: key === 'Enter' && type === 'keyDown' ? '\r' : '' },
      })
    );
  }
}
