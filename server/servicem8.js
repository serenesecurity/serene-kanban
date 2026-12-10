const BASE = 'https://api.servicem8.com/api_1.0';

export function createServiceM8Client(apiKey) {
  async function request(path, options = {}) {
    const res = await fetch(`${BASE}${path}`, {
      ...options,
      headers: {
        'X-API-Key': apiKey,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`SM8 ${res.status}: ${path} — ${body}`);
    }
    return res.json();
  }

  return {
    fetchAllJobs() {
      return request('/job.json');
    },
    fetchJob(uuid) {
      return request(`/job/${uuid}.json`);
    },
    fetchAllQueues() {
      return request('/jobqueue.json');
    },
    fetchAllCompanies() {
      return request('/company.json');
    },
    fetchCompanyName(uuid) {
      return request(`/company/${uuid}.json`).then((c) => c.name || '');
    },
    fetchAllContacts() {
      return request('/companycontact.json');
    },
    addJobNote(jobUuid, note) {
      return request('/note.json', {
        method: 'POST',
        body: JSON.stringify({ related_object: 'job', related_object_uuid: jobUuid, note }),
      });
    },
    fetchAllJobMaterials() {
      return request('/jobmaterial.json');
    },
    fetchAllJobChecklists() {
      return request('/JobChecklist.json');
    },
    fetchJobByNumber(jobNumber) {
      const f = encodeURIComponent(`generated_job_id eq '${String(jobNumber).replace(/'/g, '')}'`);
      return request(`/job.json?%24filter=${f}`).then((rows) => rows[0] || null);
    },
    fetchJobMaterials(jobUuid) {
      const f = encodeURIComponent(`job_uuid eq '${jobUuid}'`);
      return request(`/jobmaterial.json?%24filter=${f}`);
    },
    fetchJobAttachments(jobUuid) {
      const f = encodeURIComponent(`related_object_uuid eq '${jobUuid}'`);
      return request(`/attachment.json?%24filter=${f}`);
    },
    async fetchAttachmentFile(uuid) {
      const res = await fetch(`${BASE}/Attachment/${uuid}.file`, { headers: { 'X-API-Key': apiKey } });
      if (!res.ok) throw new Error(`SM8 ${res.status}: attachment ${uuid}`);
      return Buffer.from(await res.arrayBuffer());
    },
    updateJob(uuid, data) {
      return request(`/job/${uuid}.json`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
  };
}
