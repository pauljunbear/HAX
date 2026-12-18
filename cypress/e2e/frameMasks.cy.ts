import { activateKey, openRecipe, visitStudio } from '../support/commands';

describe('Masks on a single photo', () => {
  it('keeps the sheet behind the brush and follows the shared mask again on reset', () => {
    visitStudio();
    openRecipe({
      version: 1,
      layers: [
        { effectId: 'invert' },
        {
          effectId: 'grayscale',
          mask: {
            inverted: false,
            strokes: [
              { mode: 'paint', points: [[0.5, 0.5]], radius: 0.2, opacity: 1, softness: 0 },
            ],
          },
        },
      ],
    });
    cy.get('[aria-label="Edit mask on Grayscale"]').should('be.visible');
    cy.document().then(doc => {
      const tile = doc.createElement('canvas');
      tile.width = 48;
      tile.height = 32;
      const ctx = tile.getContext('2d')!;
      ctx.fillStyle = '#bd4625';
      ctx.fillRect(0, 0, 48, 32);
      const photo = {
        contents: Cypress.Buffer.from(tile.toDataURL().split(',')[1], 'base64'),
        fileName: 'A long duplicate street photograph filename.png',
        mimeType: 'image/png',
      };
      cy.get('[data-testid="file-input"]').selectFile([photo, photo], { force: true });
    });
    cy.viewport(320, 600);
    cy.get('[aria-label="Inspect frame 1"]').click();
    cy.get('[aria-label="Layer for this photo"]').should('have.value', '1');
    cy.get('.hx-frame-edit').should(([row]) => {
      expect(row.scrollWidth).to.be.at.most(row.clientWidth + 1);
    });
    const edit = '[aria-label="Edit mask for this photo"]';
    const reset = '[aria-label="Follow shared mask"]';
    cy.get(edit).click();
    cy.get('[aria-label="Paint on photo"]').focus().trigger('keydown', { key: 'ArrowRight' });
    activateKey('Escape');
    cy.get(edit).should('be.focused');
    cy.get('.hx-detail-view [aria-label="Mix for frame 1"]').should('be.visible');
    cy.get(reset).should('be.disabled');
    cy.get(edit).click();
    cy.contains('.hx-mask button', 'Remove mask').click();
    cy.get(reset).should('be.enabled');
    cy.get('[aria-label="Layer for this photo"]').select('0');
    cy.get(reset).should('be.disabled');
    cy.get('[aria-label="Layer for this photo"]').select('1');
    cy.get('[aria-label="Next frame"]').click();
    cy.get(reset).should('be.disabled');
    cy.get('[aria-label="Previous frame"]').click();
    cy.get(reset).should('be.enabled').click();
    cy.get('[aria-label="Back to sheet"]').click();
    cy.get('.hx-sheet-grid[aria-busy=false]').should('be.visible');
    cy.get('[aria-label="Custom mask on frame 1"]').should('not.exist');
    cy.get('[aria-label="Back to editor"]').click();
    cy.get('[aria-label="Edit mask on Grayscale"]').should('exist');
  });
});
