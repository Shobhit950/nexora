import { mapFields } from '../map-fields';
import type { MappingConfig } from '../mapping.schema';

const input = {
  http: {
    body: {
      title: 'delectus aut autem',
      completed: false,
      customer: { name: 'rahul' },
    },
  },
};

const config: MappingConfig = {
  output: 'replace',
  mappings: [
    { source: 'http.body.title', target: 'taskTitle' },
    { source: 'http.body.completed', target: 'isCompleted' },
    { source: 'http.body.customer.name', target: 'customerName' },
  ],
};

const result = mapFields(input, config);
if (result.ok) {
  console.log(JSON.stringify(result.output, null, 2));
} else {
  console.error(JSON.stringify(result.error, null, 2));
  process.exitCode = 1;
}
