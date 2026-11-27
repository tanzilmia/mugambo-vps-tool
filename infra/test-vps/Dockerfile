FROM ubuntu:24.04
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server git ca-certificates \
    && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_* \
    && useradd --create-home --shell /bin/bash mugambo \
    && chmod 0750 /home/mugambo \
    && install -d -o mugambo -g mugambo -m 0700 /home/mugambo/.mugambo /home/mugambo/.mugambo/workspace
RUN install -d -o mugambo -g mugambo -m 0700 /home/mugambo/.mugambo/workspace/notes \
    && printf 'Welcome to the Mugambo test workspace.\nFiles here live on the Ubuntu SSH fixture.\n' > /home/mugambo/.mugambo/workspace/welcome.txt \
    && chown mugambo:mugambo /home/mugambo/.mugambo/workspace/welcome.txt \
    && chmod 0600 /home/mugambo/.mugambo/workspace/welcome.txt
COPY sshd_config /etc/ssh/mugambo_sshd_config
COPY entrypoint.sh /usr/local/bin/mugambo-fixture
EXPOSE 22
ENTRYPOINT ["/bin/sh", "/usr/local/bin/mugambo-fixture"]
