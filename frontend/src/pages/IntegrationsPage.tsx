import { ArrowRight, Cable, Mail, MessageSquare, Workflow } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useDemo } from '../demo/DemoProvider';
import { demoPaths } from '../demo/demoData';
import { IntegrationCard } from '../components/integrations/IntegrationCard';
import { integrationCatalog, integrationStatusFallbacks } from '../integrations/catalog';
import { SlackConnectionCard } from '../components/integrations/SlackConnectionCard';
import './integrations.css';

export function IntegrationsPage() {
  const demo = useDemo();
  useEffect(() => {
    document.title = 'Integrations | Nexora';
  }, []);

  return (
    <div className="integrations-page">
      <header className="integrations-hero dashboard-surface">
        <div className="integrations-heading">
          <span className="integrations-emblem" aria-hidden="true"><Cable size={22} /></span>
          <h1>Integrations</h1>
          <p>{demo ? 'Provider statuses and Slack tests are simulated.' : 'Explore messaging and email providers for your workflows.'}</p>
        </div>
        <div className="integrations-diagram" aria-hidden="true">
          <span className="integrations-diagram-source"><Workflow size={25} /></span>
          <span className="integrations-diagram-branch" />
          <div className="integrations-diagram-targets">
            <span><MessageSquare size={19} /></span>
            <span><Mail size={19} /></span>
          </div>
        </div>
      </header>

      <section className="integrations-providers" aria-labelledby="integrations-providers-title">
        <h2 id="integrations-providers-title">Providers</h2>
        <div className="integrations-grid">
          {integrationCatalog.map(integration => integration.id === 'slack' ?
            <SlackConnectionCard key={integration.id} integration={integration} /> : (
            <IntegrationCard key={integration.id} integration={integration} status={integrationStatusFallbacks[integration.id]} />
          ))}
        </div>
      </section>

      <section className="integrations-help dashboard-surface" aria-labelledby="integrations-help-title">
        <span className="integrations-emblem" aria-hidden="true"><Mail size={20} /></span>
        <div>
          <h2 id="integrations-help-title">Send email from a workflow</h2>
          <p>Add the Send Email action in the editor, then enter a recipient or map one from workflow data.</p>
        </div>
        <Link to={demo ? demoPaths.workflows : "/dashboard/workflows"} className="integrations-workflows-link">
          Open My Workflows <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </section>
    </div>
  );
}
