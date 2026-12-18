import { activateKey, visitStudio } from '../support/commands';

function checkAccessibility() {
  cy.readFile('node_modules/axe-core/axe.min.js', { log: false }).then(source => {
    cy.window()
      .then(win => {
        const script = win.document.createElement('script');
        script.textContent = source;
        win.document.head.appendChild(script);
        script.remove();
        return win.axe.run(win.document);
      })
      .then(({ violations, passes }) => {
        expect(passes.length, 'axe checks executed').to.be.greaterThan(0);
        const summary = violations.map(
          v =>
            v.id +
            ' ' +
            v.nodes.map(node => node.target.join(' ') + ' ' + node.failureSummary).join('\n')
        );
        expect(violations, summary.join('\n')).to.have.length(0);
      });
  });
}

describe('Simple editor accessibility', () => {
  it('has one main landmark and a keyboard accessible effects gallery', () => {
    visitStudio('/');
    cy.get('main').should('have.length', 1);
    cy.get('.q-dial-ruler').should('be.visible');
    checkAccessibility();
    cy.get('button[aria-label="All effects"]').focus();
    activateKey('Enter');
    cy.get('input[type="search"]').should('have.focus');
    checkAccessibility();
    activateKey('Escape');
    cy.get('button[aria-label="All effects"]').should('have.focus');
  });
});

describe('Studio accessibility', () => {
  beforeEach(() => visitStudio());

  it('has a named editor, ordered headings and no axe violations', () => {
    cy.get('main').should('have.length', 1);
    cy.get('h1').should('have.length', 1).and('contain.text', 'imHAX');
    cy.get('h1, h2, h3, h4, h5, h6').each(($heading, index, headings) => {
      if (index > 0) {
        const current = Number($heading[0].tagName[1]);
        const previous = Number(headings[index - 1].tagName[1]);
        expect(current - previous, $heading.text()).to.be.lessThan(2);
      }
    });
    checkAccessibility();
  });

  it('reaches the editor with the first Tab and skip link', () => {
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.focused().should('have.attr', 'href', '#editor');
    cy.focused().should('be.visible');
    activateKey('Enter');
    cy.get('#editor').should('be.focused');
  });

  it('opens the export list with the keyboard and restores focus on Escape', () => {
    const toggle = '[data-testid="export-button"]';
    cy.get(toggle).focus();
    activateKey('Enter');
    cy.get(toggle).should('have.attr', 'aria-expanded', 'true');
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.focused().should('contain.text', 'PNG');
    activateKey('Escape');
    cy.get(toggle).should('have.attr', 'aria-expanded', 'false');
    cy.get(toggle).should('be.focused');
  });

  it('keeps keyboard focus in the transition dialog and returns it on close', () => {
    const launch = 'button[aria-label="Transition"]';
    cy.get(launch).focus();
    activateKey('Enter');
    cy.get('dialog[open]').should('be.visible');
    cy.get('button[aria-label="Close transition"]').should('be.focused');
    cy.get('canvas[aria-label="Transition preview"]').should('be.visible');
    checkAccessibility();
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.focused().parents('dialog[open]').should('have.length', 1);
    activateKey('Escape');
    cy.get('dialog').should('not.exist');
    cy.get(launch).should('be.focused');
    cy.get(launch).click();
    cy.get('button[aria-label="Close transition"]').click();
    cy.get('dialog').should('not.exist');
    cy.get(launch).should('be.focused');
  });

  it('keeps the photo and export controls within a phone viewport', () => {
    cy.viewport(390, 844);
    cy.get('[aria-label="Photo"]').should('be.visible');
    cy.get('[data-testid="export-button"]').should('be.visible').click();
    cy.contains('button', 'Editable recipe').should('be.visible');
    cy.document().should(doc => {
      expect(doc.documentElement.scrollWidth).to.be.at.most(doc.documentElement.clientWidth);
    });
  });
});
