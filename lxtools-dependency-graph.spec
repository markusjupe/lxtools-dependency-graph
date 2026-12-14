Summary: LXTools Dependency Graph - Object dependency explorer; read-only where-used and dependency graph for BIG-IP LTM (iApps LX)
Name: lxtools-dependency-graph
Version: %{app_version}
Release: %{app_release}
BuildArch: noarch
Group: Development/Tools
License: Proprietary - for lab / debug use only
Packager: Markus Jupe
AutoReqProv: no

%description
Read-only iApps LX package. Visualises how BIG-IP LTM objects depend on each other
(Virtual Server -> Pool -> Member -> Node -> Monitor, iRules, Profiles, Persistence,
LTM Policies, SNAT pools, Data Groups), answers "where is this used?" and lists
unreferenced objects. Authored by Markus Jupe. Not an F5 product.

# iApps LX installer requires the install dir to be named after the RPM package (see TMOS-sys-db-explorer).
%define IAPP_INSTALL_DIR /var/config/rest/iapps/%{name}

%prep
%build

%install
rm -rf $RPM_BUILD_ROOT
mkdir -p $RPM_BUILD_ROOT%{IAPP_INSTALL_DIR}
cp -r %{_stagedir}/%{app_name}/* $RPM_BUILD_ROOT%{IAPP_INSTALL_DIR}/

%clean
rm -rf $RPM_BUILD_ROOT

%files
%defattr(-,root,root)
%dir %{IAPP_INSTALL_DIR}
%{IAPP_INSTALL_DIR}/manifest.json
%{IAPP_INSTALL_DIR}/nodejs/depGraphWorker.js
%{IAPP_INSTALL_DIR}/nodejs/lib/depgraph-core.js
%config(noreplace) %{IAPP_INSTALL_DIR}/nodejs/config.json
%{IAPP_INSTALL_DIR}/presentation/index.html
