describe('Render worker determinism', () => {
  it('renders all four layers and matches the main thread on every byte', () => {
    cy.visit('/devtest/worker');
    cy.get('[data-testid="report"]', { timeout: 45000 })
      .should('not.contain', 'running')
      .then($report => {
        const report = JSON.parse($report.text());
        expect(report.status, $report.text()).to.match(/^PASS/);
        expect(report.workerRecomputed).to.equal(4);
        const [width, height] = report.dims.split('x').map(Number);
        expect(report.totalBytes).to.be.greaterThan(0);
        expect(report.totalBytes).to.equal(width * height * 4);
        expect(report.maxDiff).to.equal(0);
        expect(report.diffCount).to.equal(0);
      });
    cy.get('[data-testid="status"]').should('contain', 'PASS');
  });
});
