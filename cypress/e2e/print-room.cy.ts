import { activateKey, openRecipe, visitStudio } from '../support/commands';

const byLabel = (name: string) => cy.get('[aria-label="' + name + '"]');
const room = '.hx-print';
const ready = () =>
  cy.contains(room + ' button', 'Apply print', { timeout: 25000 }).should('be.enabled');
function visibleIn(container: string, selector: string) {
  cy.get(selector).should(node => {
    const parent = node.closest(container)[0].getBoundingClientRect();
    const box = node[0].getBoundingClientRect();
    expect(box.left).to.be.at.least(parent.left - 1);
    expect(box.right).to.be.at.most(parent.right + 1);
  });
}
describe('Still print comparisons', () => {
  it('keeps a custom thumbnail, restores a pinned comparison and applies editable layers', () => {
    visitStudio();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
    byLabel('Paint mask on Invert').should('be.visible');
    cy.viewport(320, 600);
    byLabel('Print room').click();
    cy.contains(room + ' button', 'Single effects').click();
    byLabel('Preview Silver Reversal').click();
    ready();
    cy.contains(room + ' button', 'Pin print').click();
    visibleIn(room, '[aria-label="Unpin print"]');
    cy.contains(room + ' button', 'Mixes').click();
    cy.contains(room + ' button', 'Recall').click();
    visibleIn('.pr-strip', '[aria-label="Preview Silver Reversal"]');
    const tile = '[aria-label="Preview Silver Reversal"] canvas';
    cy.get<HTMLCanvasElement>(tile).should('have.css', 'opacity', '1');
    cy.get<HTMLCanvasElement>(tile).then(([canvas]) => {
      const before = canvas.toDataURL();
      byLabel('Finishing effect').select('linocut');
      ready();
      cy.get<HTMLCanvasElement>(tile).should(([changed]) => {
        expect(changed.toDataURL() !== before).to.equal(true);
      });
    });
    ready().click();
    byLabel('Paint mask on Linocut').should('exist');
    byLabel('Paint mask on Invert').should('exist');
    byLabel('Undo').click();
    byLabel('Paint mask on Linocut').should('not.exist');
    byLabel('Print room').click();
    ready();
    activateKey('Escape');
    byLabel('Print room').should('have.focus');
  });
});
