import { zlibSync } from 'fflate';
import { activateKey, openRecipe, visitStudio } from '../support/commands';

const face = (coverage: number[]) => ({
  label: 'face',
  width: 2,
  height: 1,
  alpha: Cypress.Buffer.from(zlibSync(Uint8Array.from(coverage))).toString('base64'),
});
const fit = () => cy.contains('button', 'Fit subjects');

describe('Fit subjects across a sheet', () => {
  beforeEach(() => {
    visitStudio();
    openRecipe({
      version: 1,
      layers: [
        { effectId: 'invert', mask: { inverted: false, strokes: [], subject: face([0, 255]) } },
      ],
    });
    cy.get('[aria-label="Edit mask on Invert"]').should('be.visible');
    cy.document().then(doc => {
      const tile = doc.createElement('canvas');
      tile.width = 48;
      tile.height = 32;
      const ctx = tile.getContext('2d')!;
      ctx.fillStyle = '#e35a22';
      ctx.fillRect(0, 0, 48, 32);
      const photo = {
        contents: Cypress.Buffer.from(tile.toDataURL().split(',')[1], 'base64'),
        fileName: 'portrait on a busy street.png',
        mimeType: 'image/png',
      };
      cy.get('[data-testid="file-input"]').selectFile([photo, photo, photo], { force: true });
    });
    cy.get('.hx-sheet-grid[aria-busy=false]').should('be.visible');
  });

  it('fits only selected photos, keeps a miss for review and undoes the run', () => {
    cy.viewport(320, 600);
    let count = 0;
    cy.intercept('POST', '/api/local-subject', request => {
      count++;
      request.reply({ body: count === 1 ? face([255, 0]) : { empty: true } });
    }).as('refit');
    cy.get('[aria-label="Include frame 3"]').click();
    fit().click();
    cy.get('.hx-fit-summary').should('contain', '1 fitted, 1 unchanged');
    cy.get('@refit.all').should('have.length', 2);
    cy.get('[aria-label="Custom mask on frame 1"]').should('exist');
    cy.get('[aria-label="Custom mask on frame 2"]').should('not.exist');
    cy.get('.hx-fit').should(([row]) => {
      expect(row.scrollWidth).to.be.at.most(row.clientWidth + 1);
    });
    cy.get('[aria-label="Review frame 2"]').click();
    cy.get('.hx-sheet-message').should('contain', 'No match / face');
    cy.get('[aria-label="Follow shared mask"]').should('be.disabled');
    cy.get('[aria-label="Back to sheet"]').click();
    cy.contains('button', 'Exclude review').click();
    cy.get('[aria-label="Include frame 1"]').should('have.attr', 'aria-pressed', 'true');
    cy.get('[aria-label="Include frame 2"]').should('have.attr', 'aria-pressed', 'false');
    cy.get('[aria-label="Include frame 3"]').should('have.attr', 'aria-pressed', 'false');
    cy.get('[aria-label="Include frame 2"]').click();
    cy.get('[aria-label="Review frame 2"]').should('exist');
    cy.contains('button', 'Undo fitting').click();
    cy.get('[aria-label="Custom mask on frame 1"]').should('not.exist');
    cy.get('[aria-label="Include frame 3"]').should('have.attr', 'aria-pressed', 'false');
    fit().should('be.focused');
  });

  it('returns focus on cancellation and leaves no partial masks', () => {
    cy.intercept('POST', '/api/local-subject', { delay: 1200, body: face([255, 0]) });
    fit().click();
    cy.contains('button', 'Cancel fitting').should('be.focused');
    activateKey('Escape');
    cy.contains('.hx-sheet-message', 'Fitting canceled').should('be.visible');
    fit().should('be.focused');
    cy.get('.hx-frame .hx-custom-mask').should('not.exist');
    cy.contains('button', 'Undo fitting').should('not.exist');
  });
});
